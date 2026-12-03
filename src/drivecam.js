// The follow camera's yaw while you drive (crime.js updateDriving calls driveCamYaw every frame).
// Free look: the mouse (pointer lock), the arrow keys and the phone's right-thumb drag all mark a look (lookInput:
// cam.lookIdle = 0). While you're looking - and for DRIVE_CAM.hold seconds after you stop - the camera keeps its angle
// RELATIVE TO THE CAR: look straight back and it stays looking back through the bends. Then it swings back behind the
// car, easing in over DRIVE_CAM.ease s, gently when slow and briskly at speed (frame-rate independent: src/frameclock.js
// damp). Stopped, it doesn't swing back at all. Holding Q (main.js keys.KeyQ: look behind) faces backwards at once and
// snaps back behind on release (cam.snap: main.js updateCamera jumps the camera there instead of swooping through the car).
import { damp } from './frameclock.js';

// Scale large-vehicle framing with the shared wheel, pinch and button zoom.
// At the initial 3.7 setting the existing wide view stays exactly the same.
export function vehicleCameraZoom(distance, profile) {
  if (!profile?.camZoom) return 1;
  const d = Math.max(2.5, Math.min(12, distance));
  return d <= 3.7 ? 0.3 + 0.7 * (d - 2.5) / 1.2 : 1 + 0.6 * (d - 3.7) / 8.3;
}

export const DRIVE_CAM = Object.freeze({
  hold: 2.5,          // s without look input before it starts swinging back
  ease: 1.2,          // s over which the swing-back comes up to its full rate
  rateSlow: 1.0,      // 1/s: the swing-back rate at a crawl (~5 m/s)
  rateFast: 3.6,      // 1/s: ... and from fastV up
  fastV: 22,          // m/s (~80 km/h)
  stillV: 1.5,        // m/s: slower than this, no swing-back (parked: look around as long as you like)
});
const TAU = Math.PI * 2;
export const wrapAngle = a => { a %= TAU; return a > Math.PI ? a - TAU : a < -Math.PI ? a + TAU : a; };

// The clip mode's cinematic follow camera (src/clipmode.js; main.js updateCamera applies it): lower, wider, further
// back, a slow lazy follow (position AND aim damped), and optionally a slow orbit round the player for b-roll.
export const CINE_CAM = Object.freeze({
  lift: -0.45,        // m: aim lower than the game camera (the head of a walker, the roof of a car)
  pitchMax: 0.1,      // rad: never higher than this above the target (a low, street-level angle)
  pitchMin: -0.06,
  distMul: 1.35,      // further back...
  fov: 70,            // ...and wider (the game's is 62)
  rate: 0.32,         // x the game's follow rate: slow, smooth, a little behind the action
  aimRate: 6,         // 1/s: how fast the aim catches up with the player (a car at 20 m/s: ~3 m behind)
  orbit: 0.16,        // rad/s round the player in orbit mode (~40 s a turn)
});
/** state: { mode: 0 off | 1 cinematic | 2 cinematic + orbit, yawOff } -> the camera's adjustments, or null when off */
const CINE_OUT = { lift: 0, distMul: 1, pitchMax: Infinity, pitchMin: -Infinity, rate: 1, yawOff: 0, aimRate: 0 };   // (reused: no garbage per frame)
export function cineCam(state, dt) {
  if (!state) return null;
  const o = CINE_OUT;
  if (!state.mode) {                                    // off: an orbit unwinds back behind the player, then nothing
    state.yawOff = damp(state.yawOff || 0, 0, 1.5, dt);
    if (Math.abs(state.yawOff) < 1e-3) { state.yawOff = 0; return null; }
    o.lift = 0; o.distMul = 1; o.pitchMax = Infinity; o.pitchMin = -Infinity; o.rate = 1; o.yawOff = state.yawOff; o.aimRate = 0;
    return o;
  }
  if (state.mode === 2) state.yawOff = wrapAngle((state.yawOff || 0) + CINE_CAM.orbit * dt);
  else state.yawOff = damp(state.yawOff || 0, 0, 1.2, dt);
  o.lift = CINE_CAM.lift; o.distMul = CINE_CAM.distMul; o.pitchMax = CINE_CAM.pitchMax; o.pitchMin = CINE_CAM.pitchMin;
  o.rate = CINE_CAM.rate; o.yawOff = state.yawOff; o.aimRate = CINE_CAM.aimRate;
  return o;
}

/** a look input (mouse move, arrow keys, touch look drag): the swing-back waits */
export function lookInput(cam) { cam.lookIdle = 0; }

/** the same camera for everything else you ride or drive (a Lime, the ferry's helm, a jet ski): look round with the
 *  mouse / arrows / thumb, it holds there, then swings back behind - as in a car (no look-behind key: Q is the bell) */
export function rideCam(cam, heading, speed, dt, keys) {
  if (keys && (keys.ArrowLeft || keys.ArrowRight)) lookInput(cam);
  return driveCamYaw(cam, heading, speed, dt, false);
}

/**
 * cam: { yaw, lookIdle, snap }, heading: the car's (rad), speed: |v| m/s, dt: s, behind: the look-behind key held.
 * Returns the state: 'behind' | 'hold' | 'return'.
 */
export function driveCamYaw(cam, heading, speed, dt, behind = false) {
  const dh = cam.lastHeading == null ? 0 : wrapAngle(heading - cam.lastHeading);
  cam.lastHeading = heading;
  cam.lookIdle = (cam.lookIdle ?? Infinity) + dt;
  if (behind) {                                         // look behind: straight back, following the car
    if (!cam.behindHeld) { cam.behindHeld = true; cam.snap = true; }
    cam.yaw = heading + Math.PI;
    return 'behind';
  }
  if (cam.behindHeld) {                                 // let go: straight back behind the car
    cam.behindHeld = false; cam.snap = true; cam.yaw = heading; cam.lookIdle = Infinity;
    return 'return';
  }
  if (cam.lookIdle < DRIVE_CAM.hold) {                  // looking (or just did): the angle to the car is held
    cam.yaw += dh;
    return 'hold';
  }
  const e = Math.min(1, (cam.lookIdle - DRIVE_CAM.hold) / DRIVE_CAM.ease), ease = e * e * (3 - 2 * e);
  const f = Math.max(0, Math.min(1, (speed - 5) / (DRIVE_CAM.fastV - 5)));
  const still = Math.min(1, Math.max(0, speed / DRIVE_CAM.stillV));
  const rate = (DRIVE_CAM.rateSlow + (DRIVE_CAM.rateFast - DRIVE_CAM.rateSlow) * f) * ease * still;
  const off = wrapAngle(cam.yaw - heading);
  cam.yaw = heading + damp(off, 0, rate, dt);
  return 'return';
}
