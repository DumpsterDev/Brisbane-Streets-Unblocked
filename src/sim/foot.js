// The player's on-foot step, lifted out of src/main.js updatePlayer (2026-10-26) so the very same arithmetic runs in
// three places: the solo game, the online mode's prediction in the browser (src/multiplayer), and the game server's room
// (server/room.mjs). Pure: numbers in, numbers out - no meshes, audio, DOM, time or randomness; the caller turns `out`
// into footsteps, animation and HUD. Allocation-free in the step (shared scratch objects: one step at a time).
//
// The world it asks (src/sim/world.js makes one from the game's W / world; the server from the baked sim pack):
//   groundY(x, z)       the walking height (runtime floors first)       walkable(x, z)      may you stand there
//   surfaceAt(x, z)     the raster code (6 = a building)                floorY(x, z)        a runtime floor's height, NaN off one
//   inLagoon(x, z)      the real ponds / lagoons                        inLagoonRing(x, z)  the Streets Beach sheet drawn over the lawn
//   openWater(x, z)     (optional) the river past a railing
//   col                 { resolve(pos, r, y, ht, deck), pointBlocked(x, y, z) }      src/physics.js Collision
//   decks               (optional) { support(x, z, yRef, g, road), hit, segRoad(i) }  src/osm/decks.js
export const FOOT = Object.freeze({
  r: 0.25,            // the body on foot: toes ~0.17 m ahead of the centre, hands ~0.27 m to the side - 0.25 touches walls and poles
  rideR: 0.45,        // on a scooter / a bike
  height: 1.7,
  walk: 1.65, run: 7.4, dodge: 9,
  jumpV: 4.3, gravity: 13,
  ease: 12, easeAir: 2,          // the velocity eases to its target at dt * ease on the ground, dt * easeAir in the air
  turn: 12, faceTurn: 14,        // the heading eases to the way you move / the way you're told to face
  stepEvery: 1.35,               // metres between footsteps
  stepDown: 0.3, airborne: 0.4,  // a drop under stepDown is walked down; more than airborne over the ground and you're in the air
  lagoonSlow: 0.45, lagoonSink: 0.5,
  springW: 18,                   // the kerb-step spring (critically damped: exact for any dt)
});

/** a fresh body for the server (the browser's is the game's `player`) */
export function newFootState(x = 0, z = 0, heading = 0) {
  return { x, z, y: 0, vx: 0, vz: 0, vy: 0, kx: 0, kz: 0, speed: 0, heading, grounded: true, stepY: 0, stepV: 0, footT: 0,
    deckRoad: null, dodgeT: 0, down: 0, inLagoon: false, riding: null };
}

/** keys / a joystick -> the world-space move the body wants: fwd / str in [-1, 1] relative to the camera's yaw */
export function moveVector(yaw, fwd, str, out) {
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  out.mx = fx * fwd + (-fz) * str; out.mz = fz * fwd + fx * str;
  return out;
}

// The 1 m raster marks every cell a building outline touches, so its building cells stick out up to a metre past the
// real wall (and past a recessed shopfront): along that edge band the building's own collider polygon decides.
export function footWalkable(world, x, z, y) {
  if (world.levelY && y !== undefined) { const l = world.levelY(x, z, y); if (l === l) return true; }   // (a station's level at your height: src/sim/levels.js)
  if (world.walkable(x, z)) return true;
  if (world.surfaceAt(x, z) !== 6 || world.col.pointBlocked(x, 1.0, z)) return false;
  return world.walkable(x + 1, z) || world.walkable(x - 1, z) || world.walkable(x, z + 1) || world.walkable(x, z - 1);
}
// Up on an elevated deck on foot: the deck is your floor - decks.support(): the deck you're on while it is under you,
// else whatever is within a step - its barriers hold you in, and walking down a ramp hands you back to the ground.
// .y is NaN at the open edge of a deck (a wall); .road = the deck that won, null = the ground. (A shared object.)
const FLOOR = { y: 0, road: null };
export function deckFloor(world, x, z, yRef, road) {
  const DK = world.decks, g = world.groundY(x, z);
  FLOOR.y = DK ? DK.support(x, z, yRef, g, road) : g;
  FLOOR.road = DK && DK.hit >= 0 ? DK.segRoad(DK.hit) : null;
  return FLOOR;
}
/** can a body at height y stand at (x, z): ground you may walk on, or (road: up on that deck) a deck surface within a step */
export function standable(world, x, z, y, road) {
  if (!road) return footWalkable(world, x, z, y);
  const f = deckFloor(world, x, z, y, road);
  return f.y === f.y && (!!f.road || footWalkable(world, x, z));
}

/**
 * The on-foot velocity, heading, jump and footstep clock (nothing moves yet: moveBody does).
 * inp: { mx, mz (the world-space move: any length, normalised here; 0,0 = standing), run, jump, hold (standing your
 *   ground: no walking), speedScale (combat: 1), face (a heading to turn to, or null) }
 * hooks (optional, the browser's): vault(jx, jz) -> true if a railing took the jump; jumpIn(jx, jz) -> true if the water did
 * out.step: 0 none, 1 a footstep, 2 a running one; out.jumped
 */
export function footVelocity(p, inp, world, dt, out, hooks = null) {
  out.step = 0; out.jumped = false;
  const inLagoon = world.inLagoonRing(p.x, p.z) || world.inLagoon(p.x, p.z);
  let sp = inp.run ? FOOT.run : FOOT.walk;
  sp *= inp.speedScale ?? 1;
  if (inLagoon) sp *= FOOT.lagoonSlow;
  const mx = inp.mx, mz = inp.mz, ml = Math.hypot(mx, mz);
  let tvx = 0, tvz = 0;
  if (ml > 0 && !inp.hold) { tvx = mx / ml * sp; tvz = mz / ml * sp; }
  if (p.dodgeT > 0 && !inp.hold) { tvx = (ml > 0 ? mx / ml : Math.sin(p.heading)) * FOOT.dodge; tvz = (ml > 0 ? mz / ml : Math.cos(p.heading)) * FOOT.dodge; }
  const k = Math.min(1, dt * (p.grounded ? FOOT.ease : FOOT.easeAir));
  p.vx += (tvx - p.vx) * k; p.vz += (tvz - p.vz) * k;
  p.speed = Math.hypot(p.vx, p.vz);
  const faceH = inp.face;
  if (faceH != null) { let dh = faceH - p.heading; while (dh > Math.PI) dh -= 6.283; while (dh < -Math.PI) dh += 6.283; p.heading += dh * Math.min(1, dt * FOOT.faceTurn); }
  else if (p.speed > 0.3) {
    const th = Math.atan2(p.vx, p.vz);
    let dh = th - p.heading; while (dh > Math.PI) dh -= 6.283; while (dh < -Math.PI) dh += 6.283;
    p.heading += dh * Math.min(1, dt * FOOT.turn);
  }
  // a jump: a railing in front of you (the browser's vault), the water (its jumpIn), else straight up
  if (inp.jump && p.grounded) {
    const jx = ml > 0 ? mx / ml : Math.sin(p.heading), jz = ml > 0 ? mz / ml : Math.cos(p.heading);
    if (!(hooks && hooks.vault && hooks.vault(jx, jz)) && !(hooks && hooks.jumpIn && hooks.jumpIn(jx, jz))) { p.vy = FOOT.jumpV; p.grounded = false; out.jumped = true; }
  }
  // footsteps
  p.footT -= dt * p.speed;
  if (p.footT < 0 && p.grounded && p.speed > 0.5) { p.footT = FOOT.stepEvery; out.step = p.speed > 3 ? 2 : 1; }
  return out;
}

const TMP = { x: 0, z: 0 };
/**
 * Move the body and settle it against the world: the knockback, the walls (col.resolve), the walkable raster (slide along
 * an edge, or back to where the step began), the ground or the deck under you with gravity, and the kerb-step spring.
 * p.riding (the scooter / bike object, or null) is read live: a wider body that stays on the ground and never on a deck.
 * hooks (optional, the browser's): walkOff(ox, oz, nx, nz) -> true when the water took you off a bank; wallHit() when a
 * ride hit a wall (called where main.js always did, before the ground is settled).
 * -> out.hit (a wall), out.landed (back on the ground this step)
 */
export function moveBody(p, world, dt, out, hooks = null) {
  const ox = p.x, oz = p.z, riding = p.riding;
  const inRing = world.inLagoonRing(ox, oz);
  // integrate
  p.x += (p.vx + p.kx) * dt; p.z += (p.vz + p.kz) * dt;
  p.kx *= Math.pow(0.03, dt); p.kz *= Math.pow(0.03, dt);
  if (p.down > 0 && !riding) { p.vx *= Math.pow(0.02, dt); p.vz *= Math.pow(0.02, dt); }
  // collide (up on a deck: only the deck's own colliders and barriers, src/physics.js resolve)
  let deckRd = riding ? null : p.deckRoad;
  // off a floor's head onto a deck (the Veloway ramp, map fault f0056): from a floor, ground you can't stand on with a
  // deck there within a step - the deck takes you, as getting out of a car up there does
  if (!deckRd && !riding && world.floorY && world.floorY(ox, oz) === world.floorY(ox, oz) && !footWalkable(world, p.x, p.z)) {
    const f = deckFloor(world, p.x, p.z, p.y, null);
    if (f.y === f.y && f.road && Math.abs(f.y - p.y) < 0.3) deckRd = p.deckRoad = f.road;
  }
  TMP.x = p.x; TMP.z = p.z;
  const hit = world.col.resolve(TMP, riding ? FOOT.rideR : FOOT.r, p.y, FOOT.height, deckRd);
  // (not walkable: step back to where this step began, unless something shoved you into a wall since the last one: then
  // the resolved spot is the way out, and stepping back would leave you inside the building. On foot you slide along the
  // edge - the raster is axis-aligned - instead of stopping dead every step you lean on it)
  if (!standable(world, TMP.x, TMP.z, p.y, deckRd) && !world.col.pointBlocked(ox, (p.y || 0) + 1, oz)) {
    if (!riding && hooks && hooks.walkOff && hooks.walkOff(ox, oz, TMP.x, TMP.z)) { /* off the edge of the bank: in you go */ }
    else if (!riding && standable(world, TMP.x, oz, p.y, deckRd)) { TMP.z = oz; p.vz = 0; }
    else if (!riding && standable(world, ox, TMP.z, p.y, deckRd)) { TMP.x = ox; p.vx = 0; }
    else { TMP.x = ox; TMP.z = oz; p.vx = p.vz = 0; if (riding) riding.v *= 0.3; }
  }
  p.x = TMP.x; p.z = TMP.z;
  out.hit = hit;
  if (hit && riding && hooks && hooks.wallHit) hooks.wallHit();
  // vertical (on a deck: its surface; walked off the end of its ramp onto the street: the ground again)
  const rid = p.riding;   // (the wall hook may have had you off the bike)
  let gy;
  if (deckRd) {
    const f = deckFloor(world, p.x, p.z, p.y, deckRd);
    gy = f.y === f.y ? f.y : p.y;
    if (f.y === f.y) p.deckRoad = f.road;
  } else {
    const lv = world.levelY ? world.levelY(p.x, p.z, p.y) : NaN;           // (a level at your height comes first: a concourse over a platform, a subway under one)
    gy = lv === lv ? lv : world.groundY(p.x, p.z) - (inRing && !rid ? FOOT.lagoonSink : 0);
  }
  const y0 = p.y, g0 = p.grounded;
  p.vy -= FOOT.gravity * dt; p.y += p.vy * dt;
  if (p.y <= gy) { p.y = gy; p.vy = 0; p.grounded = true; }
  // The ground is a 1 m raster with the footpath 12 cm over the road: on your feet a drop of less than a step is walked
  // down (gravity across every kerb line was a bob the camera followed)
  else if (p.grounded && p.y - gy < FOOT.stepDown) { p.y = gy; p.vy = 0; }
  if (p.y - gy > FOOT.airborne) p.grounded = false;
  if (rid) { p.y = gy; p.grounded = true; }
  // ... and the body and the camera ease over the step instead of popping by it (stepY: where they still are, relative
  // to your feet). Smooth changes (a ramp, a jump, a fall) are not steps.
  const step = p.y - y0;
  if (g0 && p.grounded && !rid && step * step > 0.06 * 0.06 && step * step < 0.25) p.stepY -= step;
  if (rid || (Math.abs(p.stepY) < 1e-3 && Math.abs(p.stepV) < 1e-2)) p.stepY = p.stepV = 0;
  else { const w = FOOT.springW, e = Math.exp(-w * dt), c = p.stepV + w * p.stepY; p.stepY = (p.stepY + c * dt) * e; p.stepV = (p.stepV - w * c * dt) * e; }
  out.landed = !g0 && p.grounded;
  return hit;
}

/** one whole on-foot step: the velocity, then the body against the world */
export function stepFoot(p, inp, world, dt, out = {}, hooks = null) {
  footVelocity(p, inp, world, dt, out, hooks);
  moveBody(p, world, dt, out, hooks);
  return out;
}
