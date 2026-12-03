// The burnout, the launch and the power slide: the part of src/drift.js that moves the car, shared by the game, the
// online prediction and the game server (server/room.mjs) so a burnout online is the same burnout everywhere
// (2026-10-26). drift.js keeps the show (the tyre marks, the smoke, the squeal, the wheelspin) and reads the state here.
// State lives flat on the car (bOn, bT, bLaunch, bWig) so the prediction's car history copies it like any other field.
//   burnPre(dt, car, input, can, din)  before the drive step: while burning the car is driven with the pedals off
//                                       (held in place here, not braked by the physics) -> the input to drive with
//   burnPost(dt, car, input)            after it: the burnout's creep and wiggle, a launch's shove, a power slide's hold
//   canBurn(car)                         which cars can (not a bus)
export const BURN = Object.freeze({
  burnV: 3,              // m/s: below this, throttle + brake is a burnout (above: plain braking / a handbrake slide)
  burnCreep: 0.45,       // m/s forward it creeps while burning
  burnYaw: 0.9,          // rad/s of swing at full lock while burning
  launch: Object.freeze({ t: 0.9, acc: 5.5, after: 0.35 }),   // s, m/s^2, s of burnout needed first
  slipFrom: 1.1,         // m/s sideways: a power slide holds speed from here
});
export const canBurn = car => !!car && (car.raceSmoke === true || (car.type !== 'bus' && car.type !== 'glider' && car.type !== 'metro' && (!car.profile || car.profile.kind !== 'bus')));   // (raceSmoke: the Bus Grand Prix's buses drift and smoke like cars - src/busrace.js)
export function burnPre(dt, car, input, can = canBurn(car), din = null) {
  const burning = can && !!input.throttle && !!(input.brake || input.handbrake) && car.v < BURN.burnV && car.v > -1;
  car.bStart = burning && !car.bOn;                                                                         // (this tick began one: the show counts it)
  car.bLaunchStart = !burning && !!car.bOn && !!input.throttle && (car.bT || 0) >= BURN.launch.after;
  if (car.bLaunchStart) car.bLaunch = BURN.launch.t;
  if (!input.throttle) car.bLaunch = 0;
  car.bOn = burning; car.bT = burning ? (car.bT || 0) + dt : 0;
  if (!burning) return input;
  const d = din || (car._bdin || (car._bdin = {}));
  d.throttle = false; d.brake = false; d.handbrake = false; d.steerIn = input.steerIn; d.feel = input.feel;
  return d;
}
export function burnPost(dt, car, input) {
  const P = car.profile || {};
  if (car.bOn) {
    car.v = 0.25 + (BURN.burnCreep - 0.25) * Math.min(1, car.bT || 0);   // (over 0.2 m/s: the physics would stop a pedal-less car)
    car.bWig = (car.bWig || 0) + dt;
    const w = Math.sin(car.bWig * 7.1) * 0.16 + Math.sin(car.bWig * 12.7 + 1.1) * 0.07;   // (the tail hunting about)
    car.heading += (w + (input.steerIn || 0) * BURN.burnYaw) * dt;
  } else if (car.bLaunch > 0) {
    const k = car.bLaunch / BURN.launch.t;
    car.v = Math.min(car.maxV || P.maxV || 60, car.v + BURN.launch.acc * k * dt);
    car.bLaunch = Math.max(0, car.bLaunch - dt);
  } else if (input.throttle && input.handbrake && car.v > BURN.burnV && Math.abs(car.vs || 0) > BURN.slipFrom) {
    car.v += (P.handbrake || 6) * 0.35 * dt;                    // power slide: the throttle holds some of the speed
  }
}
export const BURN_KEYS = ['bOn', 'bT', 'bLaunch', 'bWig'];
