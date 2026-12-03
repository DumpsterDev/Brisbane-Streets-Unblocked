// The online mode's wire protocol (2026-10-26): what the browser (src/multiplayer) and the room on the game server
// (server/room.mjs, a Cloudflare Durable Object) say to each other over one WebSocket. Binary, little-endian, small:
// a phone on 4G sends a few hundred bytes a second and receives a few kilobytes. Shared by both ends so they can never
// disagree about a byte. No dependencies.
//
// Why these numbers (docs/backlog/MULTIPLAYER_PLAN.md, the Decision section): the room simulates at TICK_HZ; the browser
// predicts its own body at the same fixed tick and sends its inputs in batches of INPUT_BATCH ticks (a Durable Object
// handles ~1,000 messages a second: 50 players x 15 batches is fine, 50 x 30 inputs would not be); the room answers with
// snapshots of the players near you SNAP_NEAR_HZ times a second and of the far ones SNAP_FAR_HZ times (outgoing is free
// of charge; the phone's radio and CPU are the budget).
export const PROTOCOL = 23;   // (23, 2026-11-08 - the tracks' second pass: South Brisbane's mains at 3.7 m, Central's held to its model, Roma St P7 off P8, every mouth modelled - the trains' paths, the room's rail floors and the walkers' keep-off strips all moved, so a 22's trains and walkers would differ from everyone else's)   // (22, 2026-11-07 - the real platforms (which train is where is computed from src/rail/realtable.js and data/rail/network.json on every screen, so a 21's trains would differ from everyone else's) and the tracks' climb out, RAIL floors and walls)   // (21 on the main line, 2026-11-07: above production's 17 and try's 20; the RPG on, with its throw, boats and the flying Metro, the Valley still closed. A server and a site go out as a pair. The try line's own numbers follow.)   // (20 on try, 2026-11-06 - the RPG's throw: RPG THROWN, the room carries a thrown body along its path; and a burnt boat: FERRIES' flag 0x20 (src/sim/ferry.js FFLAG.burnt, its secs then the seconds since), RPG OVER_SIDE, BLAST's flag boat; 19, 2026-11-06 - the train door buttons: RAIL door both ways; a door opens for its button or a rider, so a 17's doors would differ from everyone else's)   // (17, 2026-11-05 - the RPG: RPG 120 both ways (src/sim/rpg.js), DAMAGE's blow 'rpg', DOWNED's how rpg 8; a 16 would see someone hurt by nothing)     // (16, 2026-11-04 - the city trains online: RAIL 32 up, a rider's body record names a train (veh 0xc000+, src/sim/rail.js); a 15 would draw a rider as in a car that isn't there)     // (15, 2026-10-30, voice-fix - voice chat's DIAG (8) and PTT (9) up, NUDGE (8) down (src/sim/voicenet.js): the browsers' voice status in the room's log, a near player whose voice is off told someone talks; a 14 room would drop a 15 page's socket on them)   // (14, 2026-10-30, sync-wild - NPC kind bird 19: the bin chickens after a player's food, run by that player's game and relayed (src/wildlife/online.js); WILD SWOOP / SNATCH and a thief's FLUSH used (src/sim/wildevents.js); a 13 would read a 19 as no kind)   // (13, 2026-10-30, sync-world2 - NPC kind mick 18: Mick leased to the player who set him off, relayed to the others, who draw it on their own copy of him (src/npcai.js, src/sim/named.js NAMED.mick); a 12 would read an 18 as no kind)   // (12, 2026-10-30 - sync-world and sync-vehicles merged, each had bumped to 11: NPC kind launch 17 (after heli 15 and jetski 16) and the Metro and HAIL below; an 11 of either branch reads the other's bytes wrongly)   // (11, the launch: NPC kinds heli 15, jetski 16 (sync-vehicles) and launch 17 (sync-world))   // (11, 2026-10-30, sync-vehicles - the sync pass's last two vehicles (pt-vehicles, sync-vehicles): the Brisbane Metro a room vehicle type (VEH.types 'metro', MISSION_CAR ops 2 / 3 - a player's own Metro beside a mission's vehicle; at its wheel the input's hold bit is HOVER up, the room lifts it and its y is the hover height on the record) and hailing a cab against the room's taxis (MSG_TAXI.HAIL 110, the hired bit on a taxi's flags - VHIRED; the walker who hails one is a shared walker detached to the asking game, relayed as kind ped); a protocol-10 game draws no Metro and stops no cab, so the two refuse each other)   // (10, 2026-10-29 - one world for everyone in a room (docs/online/SHARED_WORLD.md): the world clock and seed WORLD 95, cell authority OWNERS 96, the sky SKY 97 (src/sim/worldnet.js), the people's ids 100-104 and the wild's 105-109 (their builders' codecs), NPC kinds rider and shark; a protocol-9 game would put two players of one room in different worlds, so the two refuse each other)   // (9, 2026-10-28 - the multiplayer audit's nine streams together: safety 50-53 (public keys for mutes, reports, the owner's broadcast, chat flags; names and lines filtered by the room), voice 55 (proximity voice chat, ops in src/sim/voicenet.js), feel 60-62 (HERE / LOOK - an outfit id only, never free-form JSON / HORN), ops 70 (UPDATE), fights 80-83 (HEALTH, LIFE, PVP_STATE, LANDED), netcode 85 (PARKED_BACK) plus the car look in the colour byte's high 4 bits, the guard bit in the body flags and EXIT's force byte, perf 90-91 (PERF_CAPS, BUNDLE), security's honest FREE ticks (vx/vz carry the move) and the token in the WebSocket subprotocol, fights' police push in the input's vx/vz/kx/nx/nz at the wheel, the room's day to 17:30 (feel); a game and a server of different protocols refuse each other with words - server/ops.mjs protocolRefusal)   // (8: the shared CityCats 30-31, player against player 35-39, missions / talk / nearby chat 40-43, car lamps and damage 45; 7: seats - passengers in cars and buses, src/sim/seats.js; 2: compact snapshot records for everyone but the receiver; 3: knocks, shared NPCs, wanted stars; 4: a down body steps on both sides, brake wins on the wire; 5: both pedals - a burnout - and the short night; 6: riding, the parked cars taken)                 // (the handshake checks it: an old tab against a new room is refused with CLOSE.version) 18, 2026-11-05 - the RPG: OP.stop, a rocket stopped by a city train. 17, the same day - the RPG: RPG 120 both ways (src/sim/rpg.js), DAMAGE's blow 'rpg', DOWNED's how rpg 8; a 16 would see someone hurt by nothing)     // (16, 2026-11-04 - the city trains online: RAIL 32 up, a rider's body record names a train (veh 0xc000+, src/sim/rail.js); a 15 would draw a rider as in a car that isn't there)     // (15, 2026-10-30, voice-fix - voice chat's DIAG (8) and PTT (9) up, NUDGE (8) down (src/sim/voicenet.js): the browsers' voice status in the room's log, a near player whose voice is off told someone talks; a 14 room would drop a 15 page's socket on them)   // (14, 2026-10-30, sync-wild - NPC kind bird 19: the bin chickens after a player's food, run by that player's game and relayed (src/wildlife/online.js); WILD SWOOP / SNATCH and a thief's FLUSH used (src/sim/wildevents.js); a 13 would read a 19 as no kind)   // (13, 2026-10-30, sync-world2 - NPC kind mick 18: Mick leased to the player who set him off, relayed to the others, who draw it on their own copy of him (src/npcai.js, src/sim/named.js NAMED.mick); a 12 would read an 18 as no kind)   // (12, 2026-10-30 - sync-world and sync-vehicles merged, each had bumped to 11: NPC kind launch 17 (after heli 15 and jetski 16) and the Metro and HAIL below; an 11 of either branch reads the other's bytes wrongly)   // (11, the launch: NPC kinds heli 15, jetski 16 (sync-vehicles) and launch 17 (sync-world))   // (11, 2026-10-30, sync-vehicles - the sync pass's last two vehicles (pt-vehicles, sync-vehicles): the Brisbane Metro a room vehicle type (VEH.types 'metro', MISSION_CAR ops 2 / 3 - a player's own Metro beside a mission's vehicle; at its wheel the input's hold bit is HOVER up, the room lifts it and its y is the hover height on the record) and hailing a cab against the room's taxis (MSG_TAXI.HAIL 110, the hired bit on a taxi's flags - VHIRED; the walker who hails one is a shared walker detached to the asking game, relayed as kind ped); a protocol-10 game draws no Metro and stops no cab, so the two refuse each other)   // (10, 2026-10-29 - one world for everyone in a room (docs/online/SHARED_WORLD.md): the world clock and seed WORLD 95, cell authority OWNERS 96, the sky SKY 97 (src/sim/worldnet.js), the people's ids 100-104 and the wild's 105-109 (their builders' codecs), NPC kinds rider and shark; a protocol-9 game would put two players of one room in different worlds, so the two refuse each other)   // (9, 2026-10-28 - the multiplayer audit's nine streams together: safety 50-53 (public keys for mutes, reports, the owner's broadcast, chat flags; names and lines filtered by the room), voice 55 (proximity voice chat, ops in src/sim/voicenet.js), feel 60-62 (HERE / LOOK - an outfit id only, never free-form JSON / HORN), ops 70 (UPDATE), fights 80-83 (HEALTH, LIFE, PVP_STATE, LANDED), netcode 85 (PARKED_BACK) plus the car look in the colour byte's high 4 bits, the guard bit in the body flags and EXIT's force byte, perf 90-91 (PERF_CAPS, BUNDLE), security's honest FREE ticks (vx/vz carry the move) and the token in the WebSocket subprotocol, fights' police push in the input's vx/vz/kx/nx/nz at the wheel, the room's day to 17:30 (feel); a game and a server of different protocols refuse each other with words - server/ops.mjs protocolRefusal)   // (8: the shared CityCats 30-31, player against player 35-39, missions / talk / nearby chat 40-43, car lamps and damage 45; 7: seats - passengers in cars and buses, src/sim/seats.js; 2: compact snapshot records for everyone but the receiver; 3: knocks, shared NPCs, wanted stars; 4: a down body steps on both sides, brake wins on the wire; 5: both pedals - a burnout - and the short night; 6: riding, the parked cars taken)                 // (the handshake checks it: an old tab against a new room is refused with CLOSE.version)
export const TICK_HZ = 30, TICK = 1 / TICK_HZ;
export const INPUT_BATCH = 2;              // ticks of input per message (15 messages a second)
export const SNAP_NEAR_HZ = 15, SNAP_FAR_HZ = 5, NEAR_R = 60, MAX_NEAR = 24;   // the players within NEAR_R m, at most MAX_NEAR, at the near rate
export const ROOM_SIZE_MAX = 50;   // (the owner's room-size switch stops here: 50 is the most measured (2026-10-30, tools/test_mp_capacity.mjs: one room of 50 ~94 MB of the isolate's 128, ~5-10 ms a tick); server/safety.mjs, the lobby and the room clamp to it)
export const ROOM_CAPACITY = 50;   // (the owner's decision, 2026-10-30: one room for everyone, 50 players - measured in Node, tools/test_mp_capacity.mjs and docs/online-architecture/CAPACITY_AND_DATA_2026-10-28.md; a staging soak with phones is still to do; server/perf.mjs)
export const NAME_MAX = 20, LOOK_MAX = 320;   // bytes: a display name, a look descriptor (JSON: src/clothes.js playerLook is ~280) for the others' bodies
export const CLOSE = Object.freeze({ idle: 4000, version: 4001, full: 4002, token: 4003, restart: 4004, kicked: 4005, bad: 4006, banned: 4007, closed: 4008 });   // (banned / closed: a ban, or the owner closed online - the game shows 'closed to you' with no Rejoin by the code, never by the notice's words: pt-mod 2026-10-29; an older game reads them as a dropout and is refused on its next try)
// message kinds (byte 0)
export const MSG = Object.freeze({ HELLO: 1, INPUT: 2, PING: 3, ENTER: 4, EXIT: 5, RESPAWN: 6, CHAT: 7, HIT: 8, WANTED: 9, WELCOME: 10, SNAPSHOT: 11, JOIN: 12, LEAVE: 13, PONG: 14, NOTICE: 15, PARKED: 16, SAID: 17, TAKE_PARKED: 18, PARKED_GONE: 19, KNOCK: 20, UNKNOCK: 21, PILLION: 22, RESPAWNED: 23 /* (down: the room's answer to RESPAWN - the spot it chose, or a refusal; 2026-11-03) */, CLOCK: 24 /* (down: the minute of the day again, now and then; 2026-11-03) */, FAR: 25 /* (down: the far round's bodies beyond +-655 m at their absolute place; 2026-11-03) */, FERRIES: 30, BOARD: 31, RAIL: 32 /* (up: on and off the city trains - src/sim/rail.js) */, HIT_PLAYER: 35, DAMAGE: 36, THROW: 37, MOVE: 38, DOWNED: 39, VSTATE: 45, PUB: 50, REPORT: 51, BROADCAST: 52, FLAGS: 53, BLOCK: 54, VOICE: 55, HEALTH: 80, LIFE: 81, PVP_STATE: 82, LANDED: 83, LOOT: 84 /* (the winner takes the loser's cash: src/sim/fights.js) */, PARKED_BACK: 85 /* (85-89: the netcode stream - 85 a parked bay filled again) */, PERF_CAPS: 90, BUNDLE: 91, RPG: 120 /* (the one rocket launcher in the room: src/sim/rpg.js, server/rpg.mjs; 121-124 kept for it) */ });   // (50-53: the safety stream - a player's public key for mutes, a report, the owner's broadcast, the room's chat flags for you: src/sim/moderation.js; an older client ignores them; 54 BLOCK (up): block / unblock a player - pt-mod)   // (55: proximity voice chat - the voice stream, ops in src/sim/voicenet.js; 56-59 kept for it; an older client ignores 55)   // (90-94: the perf stream - PERF_CAPS, BUNDLE: what a phone is sent, below)   // (80-83: the fights stream - your health in the room, the hurts / heals your game gives you, passive and the weapon in hand, a blow of yours landed or refused: src/sim/fights.js)   // (35-39: player against player, the room the referee - src/sim/pvp.js; an older client ignores them)   // (30/31: the room's CityCats and getting aboard one - src/sim/ferry.js; an older client ignores 30)   // (45: the driver's lamps and the damage of the car they drive)   // (22: on the back of another player's Lime / e-bike - their id; 0 off)   // (20/21: knocked street furniture, src/sim/knockrules.js - an older client ignores them)
// the input's buttons (a byte)
export const BTN = Object.freeze({ run: 1, jump: 2, hold: 4, drive: 8, down: 16, ride: 32, free: 64, guard: 128 });   // (hold at the wheel - drive set - of the Brisbane Metro: HOVER up, held as a level while it is wanted up (src/metro/hover.js setWant: the room lifts it as the driver's screen does; a dropped input never toggles it the wrong way) - protocol 11)   // (guard: the guard is up (blocking) - the room lets less of a blow from in front through: src/sim/pvp.js blockShare)   // (free: the solo game's own code has the body this tick - in the water, over a railing, aboard a CityCat; nx / nz carry its move (cm), kx its rise (0.1 m), yaw its heading: src/multiplayer/online.js, server/room.mjs freeStep)   // (ride: on a Lime / an e-bike - yaw is the rider's heading, mz the speed over RIDE_V; the room moves the body with the ride step)
export const RIDE_V = 25;   // m/s: full scale of the ride speed on the wire (a signed byte: 0.2 m/s steps)   // (at the wheel - drive set - jump means the throttle is down as well as the brake: a burnout, src/sim/burnout.js)   // (down: knocked flat this tick - the room takes no step, as the client took none)   // (drive: the input is the wheel and the pedals - mx the wheel, mz throttle (+) / brake (-), run the handbrake; the room goes by its own knowledge of who drives)
// what a body is doing (a byte in the snapshot: the others' animation)
export const ANIM = Object.freeze({ idle: 0, walk: 1, run: 2, air: 3, down: 4, ride: 5, drive: 6, swim: 7, seat: 8 });   // (seat: a passenger - drawn sitting in their seat of the vehicle the record names)
export const BODY_SEATED = 8;   // (another body's flags: bit 3 - in a vehicle; its id (u16) and the seat (u8) follow the record)
export const BODY_GUARD = 16;   // (bit 4: their guard is up - the others draw the fighting stance; the netcode stream)
export const BODY_HELD = 32;    // (bit 5: their connection dropped and the room holds them through the grace - draw their tag faded, "reconnecting"; the server fixes 2026-10-28 - an older client ignores it)
export const FLAG = Object.freeze({ grounded: 1 });
/** the shared NPCs: kinds (what the owner's game runs; the others draw it), and how many ride each way */
/** the fight clips a relayed body can be seen playing (a record's flags: the clip's index << 4 | a 4-bit count of clips played - src/people.js move) */
export const NPC_MOVES = Object.freeze(['', 'Jab', 'Cross', 'Hook', 'Uppercut', 'Punch', 'Kick', 'Shove', 'Stab', 'Windup', 'SquareUp', 'Point', 'Beckon', 'FistShake', 'Dismiss']);   // (10-14: a taunting lad's body language - src/eshays.js gesture, 2026-11-03: the others drew a provoked pack standing dead still; an older client has no clip at those indexes and plays nothing. NET_CLIPS below keeps its own order: the fight clips only)
export const NPC_FIGHT_N = 10;   // (the first NPC_FIGHT_N of NPC_MOVES are the fight clips NET_CLIPS starts with - the gestures after them are the NPC relay's alone)
/** -> the flags byte that carries h's latest fight clip */
export function moveFlags(h) { const i = h && h.netMove ? NPC_MOVES.indexOf(h.netMove) : -1; return i > 0 ? (i << 4) | ((h.netMoveN | 0) & 15) : 0; }
export const NPC = Object.freeze({ kinds: ['', 'crackhead', 'officer', 'unit', 'eshay', 'kebab', 'swat', 'truck', 'ped', 'lime', 'ebike', 'mission', 'rider', 'shark', 'calorie', 'heli', 'jetski', 'launch', 'mick', 'bird'], MAX_UP: 32, MAX_DOWN: 24, NEAR: 80, NEAR_SKY: 400, NEAR_CAR: 170 });   // (NEAR_CAR 170, 2026-11-03: a unit or BearCat sent to 150 flickered at the 142-150 m edge, where the others make its mesh at 150 and let a record-less one go 8 m inside the reach - npcs.js OUT_M: AUDIT_2026-11-02 section 3.10)   // (19 bird: a bird of the room's habitat a player's game took off the schedule - its food's bin chickens (src/wildlife/online.js) - the state byte and flags its canonical id, anim what it does (BIRD_NET); sync-wild 2026-10-30, protocol 14)   // (18 mick: Mick of King George Square leased to a player (src/sim/named.js NAMED.mick) - the others draw the relay on their own copy of him; sync-world2 2026-10-30, protocol 13)   // (17 launch: a Water Police launch or jet ski chasing its player, run by that player's game - the state byte src/ferry/police.js launchNetState: a ski, the lights, aboard; sync-world 2026-10-30; appended after heli 15 and jetski 16 at the merge)   // (NEAR_CAR: a QPS unit or a BearCat after another player is sent within 150 m, where the others draw its mesh - at 80 m one driving off froze, then went, 70 m short of where the others stop drawing it)   // (16 jetski: the jet ski a player rides - drawn under them as their scooter is, the state byte its colour (src/water/jetski.js JSKI_COLOURS): the others drew a yellow stand-in guessed from a fast swimmer - sync-vehicles, 2026-10-30)   // (15 heli: POLAIR 2 over a 5-star chase, run by the wanted player's game - src/swat.js; sent to the others within NEAR_SKY m: it is in the sky, seen from far - pt-vehicles' sync, 2026-10-30)   // (12 rider: an AI rider - a delivery rider, a Lime or crew rider detached to a player; the state byte's low 2 bits the bike (RIDER_BIKE), bits 2-3 the livery. 13 shark: a bull shark run by the swimmer's game. Appended: the old kinds keep their bytes - the shared world, 2026-10-29. 14 calorie: Calories Guy leased to a player - the state byte is src/sim/calorie.js encodeCalState, pt-content)   // (lime / ebike: the bike a player rides, drawn under their body; mission: a person a player's mission put in the world - their look comes once by MSG_SOCIAL.NPC_LOOK, state = their pose: MISSION_POSE)
const qK = v => Math.max(-127, Math.min(127, Math.round((v || 0) * 10))), dqK = b => b / 10;        // (a knock, 0.1 m/s steps)
const qN = v => Math.max(-50, Math.min(50, Math.round((v || 0) * 100))), dqN = b => b / 100;        // (a nudge: a push on the body in cm, half a metre a tick at most)
const qA = v => Math.max(-32767, Math.min(32767, Math.round((v || 0) * 25))), dqA = q => q / 25;   // (an absolute position, 4 cm steps)
const qH8 = a => Math.round((a || 0) / (Math.PI * 2) * 256) & 255, dqH8 = b => b / 256 * Math.PI * 2;   // (a heading in 1.4 degree steps)
// the room's vehicles (milestone 3): a byte on the wire, the kind of mesh and the driving profile at both ends
export const VEH = Object.freeze({ types: ['', 'sedan', 'ute', 'bus', 'suv', 'hatch', 'van', 'taxi', 'glider', 'police', 'metro'], dims: { sedan: [4.8, 1.85], ute: [5.3, 1.9], bus: [12.2, 2.5], suv: [4.8, 1.9], hatch: [4.0, 1.8], van: [5.2, 1.95], taxi: [4.8, 1.85], glider: [12.2, 2.55], police: [4.9, 1.9], metro: [10.86, 2.6] } });   // (10 metro, 2026-10-30: the unlocked Brisbane Metro - its body on the wire is its FRONT section, as the driver's (src/metro/model.js metroFrontLen: 10.86 m of the 24.3); every screen hangs the two sections behind on that section's track (src/metro/articulate.js); its y is the road plus the hover lift - src/metro/hover.js)
export const VFLAG = Object.freeze({ driven: 1, ai: 2, brake: 4, left: 8, right: 16, siren: 32 });   // (4-32: a player's car - the brake lights, the indicators (both: hazards), a QPS car's lights and siren)
/** is this room car's siren going? The one rule: a room cab's siren bit is its hired sign (VHIRED), never a siren (the owner, 2026-11-04: sirens all day with nobody chasing - every hired cab near you wailed) */
export const sirenOn = (type, flags) => !!(flags & VFLAG.siren) && type !== 'taxi';
export const VHIRED = VFLAG.siren;   // (a room TAXI's flags: the siren's bit - a cab has no siren - says it is hired, its roof sign off: server/hail.mjs, src/taxis.js; protocol 11)
export const VWRECK = 4;   // (a car nobody drives (no driven / ai bit): bit 2 - the brake lights' bit at a wheel - says it is a burnt-out wreck: nobody takes it; the room's word, server/room.mjs wreck - the parity fixes 2026-10-29; an older client ignores it)
/** a room car's flags -> a burnt-out wreck? */
export const isWreck = f => (f & (VFLAG.driven | VFLAG.ai)) === 0 && (f & VWRECK) !== 0;
export const VDMG_WRECK = 4;   // (VSTATE's damage: 4 - the car I was in just went up, a shell now (the snapshot shows 3 and the wreck bit))
export const VDMG_SHIFT = 6;   // (flags bits 6-7: the damage everyone sees - 0 sound, 1 smoking, 2 dark smoke, 3 on fire / burnt out)   // ai: one of the room's traffic (nobody's; it stops at the lights and for you)

const TE = new TextEncoder(), TD = new TextDecoder();
const TAU = Math.PI * 2;
/** an angle (radians, any range) -> 0..65535 and back (worst error 0.00005 rad) */
export const qAngle = a => { let t = a % TAU; if (t < 0) t += TAU; return Math.round(t / TAU * 65535) & 0xffff; };
export const dqAngle = q => q / 65535 * TAU;
/** a unit-range number -> a signed byte and back */
export const qAxis = v => Math.max(-127, Math.min(127, Math.round(v * 127)));
export const dqAxis = b => b / 127;

/** a growable little-endian writer (one per connection, reused; each message leaves as its own copy) */
export class Writer {
  constructor(size = 1024) { this.buf = new ArrayBuffer(size); this.dv = new DataView(this.buf); this.u8 = new Uint8Array(this.buf); this.o = 0; }
  reset() { this.o = 0; return this; }
  ensure(n) {
    if (this.o + n <= this.buf.byteLength) return;
    let size = this.buf.byteLength * 2; while (size < this.o + n) size *= 2;
    const nb = new ArrayBuffer(size); new Uint8Array(nb).set(this.u8); this.buf = nb; this.dv = new DataView(nb); this.u8 = new Uint8Array(nb);
  }
  u8_(v) { this.ensure(1); this.dv.setUint8(this.o, v); this.o += 1; return this; }
  i8(v) { this.ensure(1); this.dv.setInt8(this.o, v); this.o += 1; return this; }
  u16(v) { this.ensure(2); this.dv.setUint16(this.o, v, true); this.o += 2; return this; }
  i16(v) { this.ensure(2); this.dv.setInt16(this.o, v, true); this.o += 2; return this; }
  u32(v) { this.ensure(4); this.dv.setUint32(this.o, v >>> 0, true); this.o += 4; return this; }
  f32(v) { this.ensure(4); this.dv.setFloat32(this.o, v, true); this.o += 4; return this; }
  /** a string: a u16 byte length then UTF-8 (cut to max bytes, on a character boundary) */
  str(s, max = 1000) {
    let b = TE.encode(String(s ?? ''));
    if (b.length > max) { b = b.subarray(0, max); while (b.length && (b[b.length - 1] & 0xc0) === 0x80) b = b.subarray(0, b.length - 1); if (b.length && b[b.length - 1] >= 0xc0) b = b.subarray(0, b.length - 1); }
    this.ensure(2 + b.length); this.dv.setUint16(this.o, b.length, true); this.u8.set(b, this.o + 2); this.o += 2 + b.length; return this;
  }
  /** the message: its own copy (an ArrayBuffer). A view of the writer would do for a browser's send(), which copies at
   *  once, but the Durable Object runtime sends a view lazily: the next message written over it went out in its place. */
  bytes() { return this.buf.slice(0, this.o); }
  /** the bytes written so far as a view of the writer (gone at the next reset: for tests and sizes) */
  view() { return this.u8.subarray(0, this.o); }
}
/** a reader over an ArrayBuffer / Uint8Array; throws on a short message */
export class Reader {
  constructor(data) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); this.u8 = u8; this.o = 0; this.n = u8.byteLength;
  }
  need(k) { if (this.o + k > this.n) throw new RangeError('short message'); }
  get left() { return this.n - this.o; }
  u8_() { this.need(1); return this.dv.getUint8(this.o++); }
  i8() { this.need(1); return this.dv.getInt8(this.o++); }
  u16() { this.need(2); const v = this.dv.getUint16(this.o, true); this.o += 2; return v; }
  i16() { this.need(2); const v = this.dv.getInt16(this.o, true); this.o += 2; return v; }
  u32() { this.need(4); const v = this.dv.getUint32(this.o, true); this.o += 4; return v; }
  f32() { this.need(4); const v = this.dv.getFloat32(this.o, true); this.o += 4; return v; }
  str() { const n = this.u16(); this.need(n); const s = TD.decode(this.u8.subarray(this.o, this.o + n)); this.o += n; return s; }
}

// ---------------------------------------------------------------- client -> server
/** HELLO: the protocol, a display name, the look (JSON) the others draw you with */
export function encodeHello(w, name, lookJson) { return w.reset().u8_(MSG.HELLO).u16(PROTOCOL).str(name, NAME_MAX).str(lookJson, LOOK_MAX).bytes(); }
export function decodeHello(r) { return { protocol: r.u16(), name: r.str(), look: r.str() }; }
/** INPUT: a batch of ticks. inputs: [{ mx, mz, yaw, run, jump, hold }] in tick order; seqLast = the sequence number of
 *  the last one (u16, wrapping: the room acks it in the snapshot and the browser replays what came after) */
export function encodeInput(w, seqLast, inputs, n = inputs.length, npcs = null, nn = npcs ? npcs.length : 0) {
  w.reset().u8_(MSG.INPUT).u16(seqLast & 0xffff).u8_(n);
  for (let i = 0; i < n; i++) {
    const t = inputs[i];
    w.i8(qAxis(t.mx)).i8(qAxis(t.mz)).u16(qAngle(t.yaw || 0)).u8_((t.run ? BTN.run : 0) | (t.jump ? BTN.jump : 0) | (t.hold ? BTN.hold : 0) | (t.drive ? BTN.drive : 0) | (t.down ? BTN.down : 0) | (t.ride ? BTN.ride : 0) | (t.free ? BTN.free : 0) | (t.guard ? BTN.guard : 0)).i8(qK(t.kx)).i8(qK(t.kz)).i8(qN(t.nx)).i8(qN(t.nz)).i8(qK(t.vx)).i8(qK(t.vz));
  }
  // the sender's NPCs (its own crackheads, cops...: what its game runs, for the others to draw), when any
  if (nn > NPC.MAX_UP) nn = NPC.MAX_UP;
  w.u8_(nn);
  for (let i = 0; i < nn; i++) {
    const q = npcs[i];
    w.u8_(q.key & 255).u8_(q.kind | 0).i16(qA(q.x)).i16(qA(q.z)).i16(qC(q.y)).u8_(qH8(q.heading)).u8_(q.anim | 0).u8_(Math.max(0, Math.min(255, Math.round((q.speed || 0) * 10)))).u8_(q.state | 0).u8_(q.flags | 0);
  }
  return w.bytes();
}
export const INPUT_TICK_BYTES = 11, NPC_UP_BYTES = 12, NPC_DOWN_BYTES = 15;
/** -> { seqLast, inputs: [{ seq, mx, mz, yaw, run, jump, hold }] } (at most 8 a message: more is a client gone wrong) */
export function decodeInput(r) {
  const seqLast = r.u16(), n = r.u8_();
  if (n < 1 || n > 8) throw new RangeError('input batch size ' + n);
  const inputs = new Array(n);
  for (let i = 0; i < n; i++) {
    const mx = dqAxis(r.i8()), mz = dqAxis(r.i8()), yaw = dqAngle(r.u16()), b = r.u8_(), kx = dqK(r.i8()), kz = dqK(r.i8()), nx = dqN(r.i8()), nz = dqN(r.i8()), vx = dqK(r.i8()), vz = dqK(r.i8());
    inputs[i] = { seq: (seqLast - (n - 1 - i)) & 0xffff, mx, mz, yaw, run: !!(b & BTN.run), jump: !!(b & BTN.jump), hold: !!(b & BTN.hold), drive: !!(b & BTN.drive), down: !!(b & BTN.down), ride: !!(b & BTN.ride), free: !!(b & BTN.free), guard: !!(b & BTN.guard), kx, kz, nx, nz, vx, vz };
  }
  const nn = r.left ? r.u8_() : 0;
  if (nn > NPC.MAX_UP) throw new RangeError('npc batch size ' + nn);
  const npcs = new Array(nn);
  for (let i = 0; i < nn; i++) {
    const key = r.u8_(), kind = r.u8_(), x = dqA(r.i16()), z = dqA(r.i16()), y = r.i16() / 100, heading = dqH8(r.u8_()), anim = r.u8_(), speed = r.u8_() / 10, state = r.u8_(), flags = r.u8_();
    npcs[i] = { key, kind, x, y, z, heading, anim, speed, state, flags };
  }
  return { seqLast, inputs, npcs };
}
/** HIT: client -> room: { who: the NPC's owner, key, kind: 1 punch, 2 kick, 3 car, power }; room -> the owner: who = who hit it */
export function encodeHit(w, who, key, kind, power) { return w.reset().u8_(MSG.HIT).u16(who).u8_(key & 255).u8_(kind | 0).u8_(Math.max(0, Math.min(255, power | 0))).bytes(); }
export function decodeHit(r) { return { who: r.u16(), key: r.u8_(), kind: r.u8_(), power: r.u8_() }; }
/** WANTED: client -> room: my stars (0-5); the room puts them in my body record for everyone */
export function encodeWanted(w, stars) { return w.reset().u8_(MSG.WANTED).u8_(Math.max(0, Math.min(5, stars | 0))).bytes(); }
export function decodeWanted(r) { return { stars: r.u8_() }; }
export function encodePing(w, t) { return w.reset().u8_(MSG.PING).u32(t).bytes(); }
/** ENTER a vehicle (its id) / EXIT the one you drive: the room decides (distance, a free seat, slow enough) */
/** ENTER a vehicle: its id, and the seat wanted (0 the wheel if it's free else a passenger seat, 1 a passenger seat) */
export function encodeEnter(w, veh, want = 0) { return w.reset().u8_(MSG.ENTER).u16(veh).u8_(want).bytes(); }
export function decodeEnter(r) { return { veh: r.u16(), want: r.left ? r.u8_() : 0 }; }
/** EXIT (force 1: the game put you out itself - your car went up, the police dragged you out, you died at the wheel; the
 *  room lets go at any speed. 0 / absent: E, the room's rules - slow enough) */
export function encodeExit(w, force = 0) { w.reset().u8_(MSG.EXIT); if (force) w.u8_(1); return w.bytes(); }
export function decodeExit(r) { return { force: r.left ? r.u8_() === 1 : false }; }
/** VSTATE: the car you drive - its lamps (VFLAG left / right / siren bits) and its damage level (0-3); sent when it changes */
export function encodeVState(w, lamps, dmg) { return w.reset().u8_(MSG.VSTATE).u8_(lamps & (VFLAG.left | VFLAG.right | VFLAG.siren)).u8_(Math.max(0, Math.min(VDMG_WRECK, dmg | 0))).bytes(); }
export function decodeVState(r) { return { lamps: r.u8_(), dmg: r.left ? r.u8_() : 0 }; }
/** PILLION: on the back of rider's bike (their player id), 0 = off it. A pillion's body record: ANIM.seat, veh = the rider, seat PILLION_SEAT */
export const PILLION_SEAT = 255, PILLION_BACK = 0.6;   // (m behind the rider: src/streetlife/vehicles.js LIME.pillionZ -0.62)
export function encodePillion(w, rider) { return w.reset().u8_(MSG.PILLION).u16(rider).bytes(); }
export function decodePillion(r) { return { rider: r.u16() }; }
/** TAKE_PARKED: one of the room's parked cars (its index in the PARKED list) - the room lifts it out of the bay with you at the wheel; PARKED_GONE: that bay is empty now */
export function encodeTakeParked(w, i) { return w.reset().u8_(MSG.TAKE_PARKED).u16(i).bytes(); }
export function decodeTakeParked(r) { return { i: r.u16() }; }
export function encodeParkedGone(w, i) { return w.reset().u8_(MSG.PARKED_GONE).u16(i).bytes(); }
export function decodeParkedGone(r) { return { i: r.u16() }; }
// KNOCK: props the room knocked over (registry indices), each with the hitter's heading and speed (0.25 m/s steps; 0: it was
// already down when you joined - lay it down, no show). UNKNOCK: one is standing again (90 s on, nobody near).
export function encodeKnock(w, list) { w.reset().u8_(MSG.KNOCK).u8_(Math.min(255, list.length)); for (let i = 0; i < list.length && i < 255; i++) { const q = list[i]; w.u16(q.i).u16(qAngle(q.heading || 0)).u8_(Math.max(0, Math.min(255, Math.round((q.speed || 0) * 4)))); } return w.bytes(); }
export function decodeKnock(r) { const n = r.u8_(), out = []; for (let i = 0; i < n; i++) out.push({ i: r.u16(), heading: r.u16() / 65535 * Math.PI * 2, speed: r.u8_() / 4 }); return out; }
export function encodeUnknock(w, i) { return w.reset().u8_(MSG.UNKNOCK).u16(i).bytes(); }
export function decodeUnknock(r) { return { i: r.u16() }; }
/** PARKED: the room's parked cars (static: colliders on both ends, drawn by the client), after WELCOME, in parts of up to 200:
 *  u16 n, then per car f32 x, f32 z, heading u16, type u8, colour u8, len u8 (x20), wid u8 (x20) = 14 B */
export const PARKED_PART = 200;
export function encodeParked(w, list, from = 0, to = list.length) {
  w.reset().u8_(MSG.PARKED).u16(to - from);
  for (let i = from; i < to; i++) { const p = list[i]; w.f32(p.x).f32(p.z).u16(qAngle(p.heading)).u8_(p.type | 0).u8_(p.color | 0).u8_(Math.round(p.len * 20)).u8_(Math.round(p.wid * 20)); }
  return w.bytes();
}
export function decodeParked(r) {
  const n = r.u16(), out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = { x: r.f32(), z: r.f32(), heading: dqAngle(r.u16()), type: r.u8_(), color: r.u8_(), len: r.u8_() / 20, wid: r.u8_() / 20 };
  return out;
}
/** PARKED_BACK (the netcode stream): bay i (its index in the PARKED list) has a car again, in this colour byte (the paint
 *  and the look: src/sim/carlook.js) - solid and drawn again on every screen */
export function encodeParkedBack(w, i, color) { return w.reset().u8_(MSG.PARKED_BACK).u16(i).u8_(color & 255).bytes(); }
export function decodeParkedBack(r) { return { i: r.u16(), color: r.u8_() }; }
/** CHAT: a line from me to the room (printable, at most CHAT_MAX characters; the room rate-limits it); SAID: who said what */
export const CHAT_MAX = 120;
export function encodeChat(w, text) { return w.reset().u8_(MSG.CHAT).str(text, CHAT_MAX).bytes(); }
export function decodeChat(r) { return { text: r.str() }; }
export function encodeSaid(w, id, text) { return w.reset().u8_(MSG.SAID).u16(id).str(text, CHAT_MAX).bytes(); }
export function decodeSaid(r) { return { id: r.u16(), text: r.str() }; }
/** RESPAWN: my game ended here (rolled, busted, back to City Hall): put me back out the front of City Hall, out of any car */
export function encodeRespawn(w) { return w.reset().u8_(MSG.RESPAWN).bytes(); }
/** RESPAWNED (23, down - 2026-11-03): the room's answer to RESPAWN - ok 1 and the spot it chose (the client lands there at once:
 *  it used SPAWN itself, the room a spiral spot 1.2-4.5 m out, and the first correction hopped the body - AUDIT_2026-11-02
 *  section 7.9), or ok 0 and where the room has the body (a refusal mid-fight: the screen goes back there, not pulled back
 *  by the corrections - section 7.3). An older client ignores it, as it does any message it has no handler for */
export function encodeRespawned(w, { ok, x, y, z, heading }) { return w.reset().u8_(MSG.RESPAWNED).u8_(ok ? 1 : 0).f32(x).f32(y).f32(z).f32(heading).bytes(); }
export function decodeRespawned(r) { return { ok: r.u8_() === 1, x: r.f32(), y: r.f32(), z: r.f32(), heading: r.f32() }; }
/** CLOCK (24, down - 2026-11-03): the room's minute of the day at its tick, again now and then (WELCOME said it once; a
 *  room that dropped time left the clients' skies a few seconds apart - AUDIT_2026-11-02 section 7.16). An older client ignores it */
export function encodeClock(w, { tick, minutes }) { return w.reset().u8_(MSG.CLOCK).u32(tick >>> 0).f32(minutes).bytes(); }
export function decodeClock(r) { return { tick: r.u32(), minutes: r.f32() }; }
/** FAR (25, down - 2026-11-03): the far round's bodies beyond the compact record's +-655 m of the receiver, at their
 *  absolute place (0.1 m steps, +-3.2 km) - the record clamps, so a player across the river sat on the edge of the big map
 *  and the player list (AUDIT_2026-11-02 section 7.13). Sent after the snapshot it belongs to; an older client ignores it */
const qAbs = v => Math.max(-32767, Math.min(32767, Math.round((v || 0) * 10)));
export function encodeFar(w, list, n = list.length) { if (n > 255) n = 255; w.reset().u8_(MSG.FAR).u8_(n); for (let i = 0; i < n; i++) { const b = list[i]; w.u16(b.id).i16(qAbs(b.x)).i16(qAbs(b.z)); } return w.bytes(); }
export function decodeFar(r) { const n = r.u8_(), out = new Array(n); for (let i = 0; i < n; i++) out[i] = { id: r.u16(), x: r.i16() / 10, z: r.i16() / 10 }; return out; }
export const FAR_CLAMP = 640;   // m: a body further than this from the receiver (either axis) goes in FAR too (the compact record clamps at 655.34)
export function decodePing(r) { return { t: r.u32() }; }

// ---------------------------------------------------------------- player against player (src/sim/pvp.js; the room referees)
/** the clips a player's body is seen playing by the others (MOVE: an index here, a byte): the fight clips first (the same
 *  order as NPC_MOVES' first NPC_FIGHT_N), then the guard, the reactions and the weapons' moves (the NPC relay's gestures, NPC_MOVES 10+, are not here: Block stays 10) */
export const NET_CLIPS = Object.freeze([...NPC_MOVES.slice(0, NPC_FIGHT_N), 'Block', 'Slip', 'HitHead', 'HitBody', 'Stagger', 'Throw', 'BatSwing', 'BatSwing2', 'BatSwing3', 'GetUp', 'Taunt']);
/** DAMAGE flags: the guard took most of it; knocked down; the last of your health (you're out) */
export const DMG = Object.freeze({ blocked: 1, down: 2, fatal: 4 });
/** DOWNED: how a player went down (for the people round them) */
export const DOWN_HOW = Object.freeze({ ko: 1, busted: 2, rolled: 3, train: 4, fall: 5, shark: 6, blast: 7, rpg: 8 });   // (8, 2026-11-05: the RPG - by the shooter; by 0 or by themselves: no credit)
//   // (4-7, 2026-11-03: a train, a fall, a bull shark, a car's blast - the kill feed read "got rolled" for every one, AUDIT_2026-11-02 section 7.4; an older client reads no line for them, an older room drops them)
/** HIT_PLAYER: client -> room: I landed this blow (src/sim/pvp.js BLOWS index) with this power (0-255: a haymaker's charge) on that player */
export function encodeHitPlayer(w, target, blow, power) { return w.reset().u8_(MSG.HIT_PLAYER).u16(target).u8_(blow | 0).u8_(Math.max(0, Math.min(255, power | 0))).bytes(); }
export function decodeHitPlayer(r) { return { target: r.u16(), blow: r.u8_(), power: r.u8_() }; }
/** DAMAGE: room -> the victim: who, the blow, the damage (0.1 hp steps), your health left in the room, the direction it came
 *  from (the angle from the attacker to you), flags (DMG) */
export function encodeDamage(w, { from, blow, amount, hp, dir, flags }) { return w.reset().u8_(MSG.DAMAGE).u16(from).u8_(blow | 0).u16(Math.max(0, Math.min(65535, Math.round((amount || 0) * 10)))).u8_(Math.max(0, Math.min(255, Math.ceil(hp || 0)))).u16(qAngle(dir || 0)).u8_(flags | 0).bytes(); }
export function decodeDamage(r) { return { from: r.u16(), blow: r.u8_(), amount: r.u16() / 10, hp: r.u8_(), dir: dqAngle(r.u16()), flags: r.u8_() }; }
/** THROW: client -> room: a weapon left my hand (BLOWS index; where, heading); room -> the others near: who threw it, the same */
export function encodeThrow(w, kind, x, y, z, heading) { return w.reset().u8_(MSG.THROW).u8_(kind | 0).f32(x).f32(y).f32(z).u16(qAngle(heading || 0)).bytes(); }
export function decodeThrow(r) { return { kind: r.u8_(), x: r.f32(), y: r.f32(), z: r.f32(), heading: dqAngle(r.u16()) }; }
export function encodeThrown(w, id, kind, x, y, z, heading) { return w.reset().u8_(MSG.THROW).u16(id).u8_(kind | 0).f32(x).f32(y).f32(z).u16(qAngle(heading || 0)).bytes(); }
export function decodeThrown(r) { return { id: r.u16(), kind: r.u8_(), x: r.f32(), y: r.f32(), z: r.f32(), heading: dqAngle(r.u16()) }; }
/** MOVE: client -> room: my body played this clip (NET_CLIPS index); room -> the others near: who, the clip */
export function encodeMove(w, clip) { return w.reset().u8_(MSG.MOVE).u8_(clip | 0).bytes(); }
export function decodeMove(r) { return { clip: r.u8_() }; }
export function encodeMoved(w, id, clip) { return w.reset().u8_(MSG.MOVE).u16(id).u8_(clip | 0).bytes(); }
export function decodeMoved(r) { return { id: r.u16(), clip: r.u8_() }; }
/** DOWNED: client -> room: I went down (DOWN_HOW: busted, rolled); room -> the people near: who, how, by whom (0: no player) */
export function encodeDowned(w, how) { return w.reset().u8_(MSG.DOWNED).u8_(how | 0).bytes(); }
export function decodeDowned(r) { return { how: r.u8_() }; }
export function encodeDownedBy(w, id, how, by) { return w.reset().u8_(MSG.DOWNED).u16(id).u8_(how | 0).u16(by | 0).bytes(); }
export function decodeDownedBy(r) { return { id: r.u16(), how: r.u8_(), by: r.u16() }; }

// ---------------------------------------------------------------- server -> client
/** WELCOME: you're in. id = your entity, tick = the room's clock now, where you stand, the room's name */
export function encodeWelcome(w, { id, tick, x, y, z, heading, room, capacity = ROOM_CAPACITY, count = 1, minutes = 630 }) {
  return w.reset().u8_(MSG.WELCOME).u16(PROTOCOL).u16(id).u32(tick).f32(x).f32(y).f32(z).u16(qAngle(heading)).u8_(capacity).u8_(count).f32(minutes).str(room, 40).bytes();
}
export function decodeWelcome(r) {
  return { protocol: r.u16(), id: r.u16(), tick: r.u32(), x: r.f32(), y: r.f32(), z: r.f32(), heading: dqAngle(r.u16()), capacity: r.u8_(), count: r.u8_(), minutes: r.f32(), room: r.str() };
}
/** SNAPSHOT: tick, the last input seq of yours the room has applied, your own velocity then (mm/s: the browser rewinds
 *  to it and replays what you pressed since), then the bodies, yours first and in full ({ id, x, y, z, heading, speed,
 *  anim, flags, veh }), the others compact (12 B: position 2 cm relative to you, height in cm, heading, speed, anim);
 *  then the vehicles: the one you are driving in full (your prediction rewinds to it), the rest compact (16 B: the
 *  same, speed in half m/s, a driven bit in place of the driver's id). */
const qV = v => Math.max(-32767, Math.min(32767, Math.round((v || 0) * 1000)));
const qC = v => Math.max(-32767, Math.min(32767, Math.round((v || 0) * 100)));   // (cm or cm/s in an i16)
const qRel = d => Math.max(-32767, Math.min(32767, Math.round((d || 0) * 50)));  // (2 cm steps, +-655 m of the receiver)
const qV8 = v => Math.max(-127, Math.min(127, Math.round((v || 0) * 2)));          // (half m/s)
const spd = b => Math.max(0, Math.min(255, Math.round((b.speed || 0) * 10)));
export function encodeSnapshot(w, tick, ackSeq, bodies, n = bodies.length, self = null, vehicles = null, nv = vehicles ? vehicles.length : 0, npcs = null, nn = npcs ? npcs.length : 0) {
  w.reset().u8_(MSG.SNAPSHOT).u32(tick).u16(ackSeq & 0xffff).i16(qV(self && self.vx)).i16(qV(self && self.vz)).i16(qV(self && self.vy)).i16(qV(self && self.kx)).i16(qV(self && self.kz)).u16(n);
  if (!n) { w.u8_(0).u8_(0).u8_(0); return w.bytes(); }
  const me = bodies[0], mx = me.x, mz = me.z;
  w.u16(me.id).f32(me.x).f32(me.y).f32(me.z).u16(qAngle(me.heading)).u8_(spd(me)).u8_(me.anim | 0).u8_(me.flags | 0).u16(me.veh | 0).u8_(me.seat | 0);
  for (let i = 1; i < n; i++) {
    const b = bodies[i];
    w.u16(b.id).i16(qRel(b.x - mx)).i16(qRel(b.z - mz)).i16(qC(b.y)).u16(qAngle(b.heading)).u8_(spd(b)).u8_(b.anim | 0).u8_(((b.wanted | 0) & 7) | (b.veh ? BODY_SEATED : 0) | (b.guard ? BODY_GUARD : 0) | (b.held ? BODY_HELD : 0));
    if (b.veh) w.u16(b.veh).u8_(b.seat | 0);
  }
  let nf = 0;
  for (let i = 0; i < nv; i++) if (vehicles[i].driver === me.id) nf++;
  if (nf > 255) nf = 255;
  let nc = nv - nf; if (nc > 255) nc = 255;   // (bytes on the wire: the list is cut, never wrapped)
  w.u8_(nf);
  for (let i = 0, k = 0; i < nv && k < nf; i++) {
    const v = vehicles[i]; if (v.driver !== me.id) continue; k++;
    w.u16(v.id).u8_(v.type | 0).u8_(v.color | 0).u8_(Math.round((v.len || 0) * 20)).u8_(Math.round((v.wid || 0) * 20)).f32(v.x).f32(v.y || 0).f32(v.z).u16(qAngle(v.heading)).i16(qC(v.v)).i8(Math.max(-127, Math.min(127, Math.round((v.steer || 0) * 100)))).i16(qC(v.vs)).u16(v.driver | 0).u8_(v.flags | 0);
  }
  w.u8_(nc);
  for (let i = 0, k = 0; i < nv && k < nc; i++) {
    const v = vehicles[i]; if (v.driver === me.id) continue; k++;
    w.u16(v.id).u8_(v.type | 0).u8_(v.color | 0).u8_(Math.round((v.len || 0) * 20)).u8_(Math.round((v.wid || 0) * 20)).i16(qRel(v.x - mx)).i16(qRel(v.z - mz)).i16(qC(v.y || 0)).u16(qAngle(v.heading)).i8(qV8(v.v)).u8_((v.flags | 0) | (v.driver ? VFLAG.driven : 0));
  }
  // other players' NPCs near the receiver (the owner's game runs them; this one draws them)
  if (nn > NPC.MAX_DOWN) nn = NPC.MAX_DOWN;
  w.u8_(nn);
  for (let i = 0; i < nn; i++) {
    const q = npcs[i];
    w.u16(q.owner).u8_(q.key & 255).u8_(q.kind | 0).i16(qRel(q.x - mx)).i16(qRel(q.z - mz)).i16(qC(q.y)).u8_(qH8(q.heading)).u8_(q.anim | 0).u8_(Math.max(0, Math.min(255, Math.round((q.speed || 0) * 10)))).u8_(q.state | 0).u8_(q.flags | 0);
  }
  return w.bytes();
}
export const SNAP_SELF_BYTES = 2 + 12 + 2 + 1 + 1 + 1 + 2 + 1, SNAP_BODY_BYTES = 2 + 2 + 2 + 2 + 2 + 1 + 1 + 1, SNAP_HEAD_BYTES = 1 + 4 + 2 + 6 + 4 + 2;   // (yours; the others: id, dx, dz, y, heading, speed, anim, flags (wanted stars))
export const SNAP_VEH_FULL_BYTES = 2 + 1 + 1 + 1 + 1 + 12 + 2 + 2 + 1 + 2 + 2 + 1, SNAP_VEH_BYTES = 2 + 1 + 1 + 1 + 1 + 2 + 2 + 2 + 2 + 1 + 1;   // (yours: id, type, colour, len, wid, xyz, heading, v, steer, vs, driver, flags; the others: id, type, colour, len, wid, dx, dz, y, heading, v, flags)
/** -> { tick, ackSeq, self: { vx, vz, vy }, bodies (yours first; others carry flags 0, veh 0), vehicles (yours first and exact; others
 *  steer 0, vs 0, driver -1 when someone drives it) } (fresh objects: the browser keeps them in its buffers) */
export function decodeSnapshot(r) {
  const tick = r.u32(), ackSeq = r.u16(), self = { vx: r.i16() / 1000, vz: r.i16() / 1000, vy: r.i16() / 1000, kx: r.i16() / 1000, kz: r.i16() / 1000 }, n = r.u16();
  if (n > 255) throw new RangeError('snapshot size ' + n);
  const bodies = new Array(n);
  let mx = 0, mz = 0;
  if (n) {
    const me = { id: r.u16(), x: r.f32(), y: r.f32(), z: r.f32(), heading: dqAngle(r.u16()), speed: r.u8_() / 10, anim: r.u8_(), flags: r.u8_(), veh: r.u16(), seat: r.u8_() };
    bodies[0] = me; mx = me.x; mz = me.z;
    for (let i = 1; i < n; i++) {
      const id = r.u16(), x = mx + r.i16() / 50, z = mz + r.i16() / 50, y = r.i16() / 100, heading = dqAngle(r.u16()), speed = r.u8_() / 10, anim = r.u8_(), flags = r.u8_();
      let veh = 0, seat = 0; if (flags & BODY_SEATED) { veh = r.u16(); seat = r.u8_(); }
      bodies[i] = { id, x, y, z, heading, speed, anim, flags, veh, seat, wanted: flags & 7, guard: !!(flags & BODY_GUARD), held: !!(flags & BODY_HELD) };
    }
  }
  const nf = r.left ? r.u8_() : 0, vehicles = [];
  for (let i = 0; i < nf; i++) vehicles.push({ id: r.u16(), type: r.u8_(), color: r.u8_(), len: r.u8_() / 20, wid: r.u8_() / 20, x: r.f32(), y: r.f32(), z: r.f32(), heading: dqAngle(r.u16()), v: r.i16() / 100, steer: r.i8() / 100, vs: r.i16() / 100, driver: r.u16(), flags: r.u8_() });
  const nc = r.left ? r.u8_() : 0;
  for (let i = 0; i < nc; i++) {
    const id = r.u16(), type = r.u8_(), color = r.u8_(), len = r.u8_() / 20, wid = r.u8_() / 20, x = mx + r.i16() / 50, z = mz + r.i16() / 50, y = r.i16() / 100, heading = dqAngle(r.u16()), v = r.i8() / 2, flags = r.u8_();
    vehicles.push({ id, type, color, len, wid, x, y, z, heading, v, steer: 0, vs: 0, driver: flags & VFLAG.driven ? -1 : 0, flags });
  }
  const nn = r.left ? r.u8_() : 0, npcs = new Array(nn);
  for (let i = 0; i < nn; i++) {
    const owner = r.u16(), key = r.u8_(), kind = r.u8_(), x = mx + r.i16() / 50, z = mz + r.i16() / 50, y = r.i16() / 100, heading = dqH8(r.u8_()), anim = r.u8_(), speed = r.u8_() / 10, state = r.u8_(), flags = r.u8_();
    npcs[i] = { owner, key, kind, x, y, z, heading, anim, speed, state, flags };
  }
  return { tick, ackSeq, self, bodies, vehicles, npcs };
}
export function encodeJoin(w, { id, name, look }) { return w.reset().u8_(MSG.JOIN).u16(id).str(name, NAME_MAX + 8).str(look, LOOK_MAX).bytes(); }   // (+8: the owner's "Brisbane Streets Admin" is 22 - a player's own name is still NAME_MAX, server/moderation.mjs nameFor)
export function decodeJoin(r) { return { id: r.u16(), name: r.str(), look: r.str() }; }
export function encodeLeave(w, id) { return w.reset().u8_(MSG.LEAVE).u16(id).bytes(); }
export function decodeLeave(r) { return { id: r.u16() }; }
export function encodePong(w, t, tick) { return w.reset().u8_(MSG.PONG).u32(t).u32(tick).bytes(); }
export function decodePong(r) { return { t: r.u32(), tick: r.u32() }; }
/** NOTICE: a word for the player (code: a CLOSE code or 0, text: what to show) */
export function encodeNotice(w, code, text) { return w.reset().u8_(MSG.NOTICE).u16(code).str(text, 120).bytes(); }
export function decodeNotice(r) { return { code: r.u16(), text: r.str() }; }

/** the kind of a received message (byte 0), or -1 for nothing */
export function kindOf(data) { const u8 = data instanceof Uint8Array ? data : new Uint8Array(data); return u8.byteLength ? u8[0] : -1; }

/** what a body's animation byte should say, from its state (the same rule on the room and in prediction) */
export function animOf(p) {
  if (p.car) return ANIM.drive;
  if (p.down > 0) return ANIM.down;
  if (p.riding) return ANIM.ride;
  if (!p.grounded) return ANIM.air;
  return p.speed > 3 ? ANIM.run : p.speed > 0.3 ? ANIM.walk : ANIM.idle;
}
/** the signed difference of two wrapping u16 sequence numbers (a - b), -32768..32767 */
export function seqDiff(a, b) { let d = (a - b) & 0xffff; if (d >= 0x8000) d -= 0x10000; return d; }

// ---------------------------------------------------------------- missions, talking, nearby chat (2026-10-28, ids 40-44)
// Each player's missions run on their own screen (solo-style); what the others need of them rides here: the look of a
// person a mission put in the world (NPC_LOOK: published once by the owner, asked for by whoever draws them), a line
// someone said in a conversation (TALK: an NPC's or the player's own, shown over the speaker to the players within
// TALK_R and voiced there only from the static voice library - never live AI or TTS for anyone else), the nearby-only
// chat (NEAR_CHAT), and a mission's vehicle made one of the room's (MISSION_CAR: Route 199's bus). An older room or
// client ignores them (the kinds it does not know).
export const MSG_SOCIAL = Object.freeze({ NPC_LOOK: 40, TALK: 41, NEAR_CHAT: 42, MISSION_CAR: 43 });
export const TALK_R = 30, TALK_NAME_MAX = 32, TALK_TEXT_MAX = 240, TALK_CLIP_MAX = 80, NPC_LOOK_MAX = 960;   // m: who hears a line or a nearby chat; bytes (a crowd look - src/crowdlook.js - is ~300-450 B of JSON; an eshay's - eshay_brain.js eshayLook - 480-720 B: at 600, 43 % of lads were never published and the others drew a stand-in in other clothes 2.5 s late - sync-world, 2026-10-30)
/** a mission person's pose on the wire (the NPC record's state byte) */
export const MISSION_POSE = Object.freeze(['walk', 'sit', 'busk', 'ride']);
/** what the kebab man is doing (his NPC record's state byte: 1 was always the chase) - the others play his clips by it */
export const KEBAB_STATE = Object.freeze(['', 'chase', 'serve', 'carve', 'wrap']);
/** a recorded clip a line may carry: 'c:<id>' (assets/voices/cache/<id>.mp3, the exported voice library) or 't:<file>.mp3' (an assets/voices take) - nothing else is ever played */
export const CLIP_RE = /^(c:[A-Za-z0-9_-]{1,64}|t:[A-Za-z0-9_-]{1,64}\.mp3)$/;
export const cleanClip = c => (typeof c === 'string' && CLIP_RE.test(c) ? c : '');
// NPC_LOOK. up: op 1 = my NPC (key) looks like this (JSON, NPC_LOOK_MAX: compactLook's); op 2 = what does owner's NPC key look like. down: owner, key, look
export function encodeNpcLook(w, key, lookJson) { return w.reset().u8_(MSG_SOCIAL.NPC_LOOK).u8_(1).u8_(key & 255).str(lookJson, NPC_LOOK_MAX).bytes(); }
/** a look as short JSON for the wire: nulls, falses and empties left out, fractions to 3 places -> the JSON, or '' if it is still over NPC_LOOK_MAX */
export function compactLook(L) {
  let j = ''; try { j = JSON.stringify(L, (k, v) => (v === null || v === false || v === undefined || v === '' ? undefined : typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v)); } catch { return ''; }
  return j && TE.encode(j).length <= NPC_LOOK_MAX ? j : '';
}
export function encodeNpcLookAsk(w, owner, key) { return w.reset().u8_(MSG_SOCIAL.NPC_LOOK).u8_(2).u16(owner).u8_(key & 255).bytes(); }
export function decodeNpcLookUp(r) { const op = r.u8_(); if (op === 1) return { op, key: r.u8_(), look: r.str() }; if (op === 2) return { op, owner: r.u16(), key: r.u8_() }; throw new RangeError('npc look op ' + op); }
export function encodeNpcLookDown(w, owner, key, lookJson) { return w.reset().u8_(MSG_SOCIAL.NPC_LOOK).u8_(3).u16(owner).u8_(key & 255).str(lookJson, NPC_LOOK_MAX).bytes(); }
export function decodeNpcLookDown(r) { const op = r.u8_(); if (op !== 3) throw new RangeError('npc look op ' + op); return { owner: r.u16(), key: r.u8_(), look: r.str() }; }
/** TALK. who: 0 = the player's own line (name and place: the room's), 1 = an NPC's line (its relay key or 0, where it stands);
 *  up: who, key, x, z, name, text, clip; down: from (the player), then the same */
export const TALK_WHO = Object.freeze({ player: 0, npc: 1 });
export function encodeTalk(w, { who = 0, key = 0, x = 0, z = 0, name = '', text = '', clip = '' }, from = -1) {
  w.reset().u8_(MSG_SOCIAL.TALK); if (from >= 0) w.u16(from);
  return w.u8_(who & 255).u8_(key & 255).f32(x).f32(z).str(name, TALK_NAME_MAX).str(text, TALK_TEXT_MAX).str(cleanClip(clip), TALK_CLIP_MAX).bytes();
}
export function decodeTalk(r, down = false) { const from = down ? r.u16() : 0; return { from, who: r.u8_(), key: r.u8_(), x: r.f32(), z: r.f32(), name: r.str(), text: r.str(), clip: cleanClip(r.str()) }; }
/** NEAR_CHAT: up a line (CHAT_MAX) for the players within TALK_R only; down: who said it */
export function encodeNearChat(w, text) { return w.reset().u8_(MSG_SOCIAL.NEAR_CHAT).str(text, CHAT_MAX).bytes(); }
export function decodeNearChat(r) { return { text: r.str() }; }
export function encodeNearSaid(w, id, text) { return w.reset().u8_(MSG_SOCIAL.NEAR_CHAT).u16(id).str(text, CHAT_MAX).bytes(); }
export function decodeNearSaid(r) { return { id: r.u16(), text: r.str() }; }
/** MISSION_CAR. up: op 1 = put a vehicle of type (a VEH code) at x, z facing heading for my mission (my earlier one goes),
 *  op 0 = my mission is done with it (an ordinary car of the room's from then); op 2 = put MY Brisbane Metro (type metro,
 *  unlocked by the code on my screen: src/metro/unlock.js) at x, z (my earlier one goes - one each, beside a mission's
 *  vehicle), op 3 = let my Metro go (protocol 11); down: its id (0: refused), type, where - the type says which of the two */
export const MISSION_CAR_OP = Object.freeze({ release: 0, ask: 1, metro: 2, metroRelease: 3 });
export function encodeMissionCar(w, op, type = 0, x = 0, z = 0, heading = 0) { return w.reset().u8_(MSG_SOCIAL.MISSION_CAR).u8_(op).u8_(type).f32(x).f32(z).u16(qAngle(heading)).bytes(); }
export function decodeMissionCar(r) { return { op: r.u8_(), type: r.u8_(), x: r.f32(), z: r.f32(), heading: dqAngle(r.u16()) }; }
export function encodeMissionCarDown(w, veh, type, x, z) { return w.reset().u8_(MSG_SOCIAL.MISSION_CAR).u16(veh).u8_(type).f32(x).f32(z).bytes(); }
export function decodeMissionCarDown(r) { return { veh: r.u16(), type: r.u8_(), x: r.f32(), z: r.f32() }; }
// ---------------------------------------------------------------- hailing a cab (2026-10-30, protocol 11, id 110)
// The room's taxis (server/traffic.mjs) stop for a fare: a game asks (a walker of its own on the kerb ahead of a vacant cab,
// or its player - src/taxis.js), the room decides (one job a cab, the cab its own traffic), pulls the cab up at the spot and
// holds it, and tells everyone near (server/hail.mjs). The walker is one of the shared walkers, detached to the asking game
// (PEOPLE DETACH: src/multiplayer/walkers.js) and relayed as kind ped in the look everyone knows, so every screen sees that
// one person get in; the cab's roof sign is the hired bit of its flags (VHIRED). A player who
// hailed one gets in with E as its fare (a back seat: src/sim/seats.js) and out with E (it pulls over first).
//   up:   op, kind, cab id, key (my walker's relay key; 0 = me, the player), x, z (the kerb spot)
//   down: op, kind, cab id, owner (who asked), key, x, z
export const MSG_TAXI = Object.freeze({ HAIL: 110 });   // (110-114: this stream)
// ---------------------------------------------------------------- in-game admins (ids 115-119; 2026-11-02, mp-admin)
// The owner's helpers in the game (docs/online/SAFETY.md, "In-game admins"). A role ('admin', 'owner') is kept by player id
// on the Safety desk (server/safety.mjs) and comes to the room with the join's check - never from the player.
//   ROLE (down): a player's role here (their entity id, the role's rank: src/sim/moderation.js ROLES) - to everyone, so a
//                badge on a name tag is the room's word (a name can't claim "Admin": server/moderation.mjs reservedName)
//   ADMIN_ACT (up): an admin's action on a player here (kick, mute, ban; the owner also make / remove admin). The room checks
//                the sender's role, the Safety desk checks it again and does it with the same code as the owner's page.
// An older game ignores ROLE; a game sends ADMIN_ACT only after a ROLE told it it may (an older room never sends one).
export const MSG_ADMIN = Object.freeze({ ROLE: 115, ADMIN_ACT: 116, FEED: 117, CODE: 118 });   // (119 kept for this stream; FEED: a kick / mute / ban in the room's feed; CODE: an admin code up, its answer down - 2026-11-02)
/** HAIL ops - up: ask (a pickup / a drop), done (my walker is in / out), cancel; down: coming (the cab pulls up), held (it's stopped at the spot), done (picked up / let out: the sign changed), off (refused, given up, the cab gone) */
export const HAIL_OP = Object.freeze({ off: 0, ask: 1, coming: 1, held: 2, done: 3, cancel: 4 });
export const HAIL_KIND = Object.freeze({ pickup: 1, drop: 2 });
export function encodeHail(w, op, kind, cab, key, x, z) { return w.reset().u8_(MSG_TAXI.HAIL).u8_(op & 255).u8_(kind & 255).u16(cab & 0xffff).u8_(key & 255).f32(x).f32(z).bytes(); }
export function decodeHail(r) { return { op: r.u8_(), kind: r.u8_(), cab: r.u16(), key: r.u8_(), x: r.f32(), z: r.f32() }; }
export function encodeHailDown(w, op, kind, cab, owner, key, x, z) { return w.reset().u8_(MSG_TAXI.HAIL).u8_(op & 255).u8_(kind & 255).u16(cab & 0xffff).u16(owner & 0xffff).u8_(key & 255).f32(x).f32(z).bytes(); }
export function decodeHailDown(r) { return { op: r.u8_(), kind: r.u8_(), cab: r.u16(), owner: r.u16(), key: r.u8_(), x: r.f32(), z: r.f32() }; }
// ---------------------------------------------------------------- operations (the ops stream, ids 70-74; 2026-10-28)
/** 70 UPDATE (down only): the server restarts in secs seconds (a deploy, a room on an old map): the game counts it down
 *  and reconnects by itself afterwards (src/multiplayer/ops.js); the text is the server's own (server/ops.mjs), never a player's */
export const MSG_OPS = Object.freeze({ UPDATE: 70 });
export function encodeUpdate(w, secs, text) { return w.reset().u8_(MSG_OPS.UPDATE).u16(Math.max(0, Math.min(3600, secs | 0))).str(text, 120).bytes(); }
export function decodeUpdate(r) { return { secs: r.u16(), text: r.str() }; }
// ---------------------------------------------------------------- feel (the feel stream, 2026-10-28, ids 60-64): src/sim/feelnet.js
// HERE: up - I'm here (input, a menu, the "I'm here" button: the idle kick counts it); down - the idle warning (seconds left, 0 all clear).
// LOOK: up - my outfit (a known outfit id only: src/sim/feelnet.js cleanLook); down - who, their look. HORN: up - I honked; down - who, their car.
export const MSG_FEEL = Object.freeze({ HERE: 60, LOOK: 61, HORN: 62 });   // (feel stream: 60-64; an older client ignores them)
// ---------------------------------------------------------------- one world for everyone in a room (ids 95-109; 2026-10-29)
// docs/online/SHARED_WORLD.md section 6. One five-id block a builder: the kernel (B1, src/sim/worldnet.js) 95-99, the
// people (B2, src/sim/peoplenet.js) 100-104, the wild (B3, src/sim/wildnet.js) 105-109. Every event message (all of them
// but WORLD and OWNERS) starts with the shared event header (src/sim/worldnet.js), so the room's log (server/worldlog.mjs)
// can validate, stamp, fan out, keep and replay any of them. Other workflows take 110 and up.
export const MSG_WORLD = Object.freeze({ WORLD: 95, OWNERS: 96, SKY: 97 });           // (98-99 kept for the kernel)
export const MSG_PEOPLE = Object.freeze({ PEOPLE: 100, BUS_STOP: 101 });             // (102-104 kept for the people)
export const MSG_WILD = Object.freeze({ WILD: 105, STREET: 106 });                   // (107-109 kept for the wild)
export const WORLD_IDS = Object.freeze({ first: 95, last: 109 });
/** a message kind of the shared world's (95-109)? */
export const isWorldKind = k => k >= WORLD_IDS.first && k <= WORLD_IDS.last;
/** an AI rider's bike (NPC kind rider: the state byte's low 2 bits) */
export const RIDER_BIKE = Object.freeze(['lime', 'ebike', 'delivery']);

// ---------------------------------------------------------------- the perf stream (ids 90-94): what each screen is sent
// PERF_CAPS: client -> room, right after HELLO: what this screen takes (the room keeps the old sends for a client that never
// says - the test bots, an older build). CAPS.bundle: a round's snapshot and its ferries in one frame (BUNDLE: one radio
// wake-up and one message event on a phone instead of two, 15 times a second). CAPS.diet: less of the far world - the
// players further than DIET.midR once a second (the map dots: 5 times a second before), and no car further than
// DIET.carR (every car anyone drove went to every phone 15 times a second, at any distance: the audit's ~21 KB/s).
export const CAPS = Object.freeze({ bundle: 1, diet: 2 });
export const DIET = Object.freeze({ midR: 250, mapEvery: TICK_HZ, carR: 220 });   // m; ticks between the far players' rounds (1 s); m (the cars drawn reach 150 m - online.js VEH_MESH_R - and a 5 Hz round ahead of that)
export function encodePerfCaps(w, flags) { return w.reset().u8_(MSG.PERF_CAPS).u8_(flags & 3).bytes(); }
export function decodePerfCaps(r) { return { flags: r.u8_() & 3 }; }
/** BUNDLE: room -> client: several messages as one frame - u8 n, then each u16 length and its bytes (parts: ArrayBuffers
 *  or Uint8Arrays, each under 64 KB; never a bundle in a bundle) */
export function encodeBundle(w, parts) {
  w.reset().u8_(MSG.BUNDLE).u8_(parts.length);
  for (const p of parts) {
    const u8 = p instanceof Uint8Array ? p : new Uint8Array(p);
    if (u8.length > 0xffff || u8[0] === MSG.BUNDLE) throw new RangeError('bundle part');
    w.u16(u8.length); w.ensure(u8.length); w.u8.set(u8, w.o); w.o += u8.length;
  }
  return w.bytes();
}
/** -> the parts (views of the frame); throws on a short or nested one */
export function decodeBundle(r) {
  const n = r.u8_(), out = new Array(n);
  for (let i = 0; i < n; i++) { const len = r.u16(); r.need(len); const v = r.u8.subarray(r.o, r.o + len); if (!len || v[0] === MSG.BUNDLE) throw new RangeError('bundle part'); out[i] = v; r.o += len; }
  return out;
}
