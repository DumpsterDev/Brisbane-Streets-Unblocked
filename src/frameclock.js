// Real time -> simulation steps for main.js's loop (tested by tools/test_frameclock.mjs).
// The time since the last rendered frame is simulated in equal sub-steps of at most `step`, so at 10-15 FPS the city
// runs at the right speed instead of in slow motion; one render follows. At most `maxFrame` of it per frame: after a
// stall the game catches up that much and then slows rather than spiralling. A gap longer than `resumeGap` (a
// background tab coming back, a breakpoint) isn't caught up at all: the simulation carries on from where it was.
export const FRAME = Object.freeze({ step: 0.05, maxFrame: 0.25, resumeGap: 1, resumeDt: 1 / 60 });

// A frozen scene needs one final draw, then only draws after a resize/settings change.
export function createPausedDrawGate() {
  let frozen = false;
  return (paused, dirty = false) => {
    if (!paused) { frozen = false; return true; }
    const draw = !frozen || dirty;
    frozen = true;
    return draw;
  };
}

/** seconds of real time since the last frame -> { n: simulation steps to run, dt: the length of each, reset: resumed } */
export function simSteps(real, o = FRAME) {
  if (!(real > 0)) return { n: 0, dt: 0, reset: false };
  if (real > o.resumeGap) return { n: 1, dt: o.resumeDt, reset: true };
  const t = Math.min(o.maxFrame, real), n = Math.max(1, Math.ceil(t / o.step - 1e-6));
  return { n, dt: t / n, reset: false };
}

/** The phones' frame-rate cap (main.js loop: 30 FPS on a display that refreshes faster): should this display refresh
 *  (requestAnimationFrame timestamp `now`, ms) draw a frame? `pace` is the caller's state ({} to start; reset() = {}).
 *  It keeps the cap's own phase instead of measuring from the last drawn frame: "at least period - 0.5 ms since the
 *  last one" drew every 4th refresh at 100 Hz (40 ms: 25 FPS, measured 2026-10-08) and lost a whole slot whenever a
 *  vsync came a hair early. Owed time is carried (at most `slack` either way, so a stall is not paid back in a burst):
 *  at 100 Hz the frames come 30/40/30 ms apart, 30 FPS on average; at 60 / 90 / 120 Hz exactly every 2nd / 3rd / 4th. */
export function paceFrame(pace, now, period, slack = Math.min(4, period * 0.12)) {
  if (pace.last === undefined || !(now >= pace.last) || now - pace.last > 1000) { pace.last = now; pace.owed = 0; return true; }
  pace.owed += now - pace.last; pace.last = now;
  if (pace.owed < period - slack) return false;
  pace.owed = Math.max(-slack, Math.min(slack, pace.owed - period));
  return true;
}

/** frame-rate independent smoothing: move `current` toward `target` as if pulled at `rate` per second for `dt` seconds
 *  (two steps of dt land exactly where one of 2 dt does; the clamped linear `current + (target - current) * min(1, rate
 *  * dt)` it replaces followed faster at low frame rates and snapped outright below rate FPS) */
export function damp(current, target, rate, dt) {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

/** The display's refresh rate, measured from requestAnimationFrame's own timestamps (the mean of the middle half of
 *  the last 90 intervals; 0 until there are 30). meter.sample(now) every rAF, meter.hz to read. */
export function refreshMeter(n = 90) {
  const d = [];
  let prev, hz = 0;
  return {
    sample(now) {
      if (prev !== undefined) {
        const dt = now - prev;
        if (dt > 2 && dt < 60) { d.push(dt); if (d.length > n) d.shift(); }
        if (d.length >= 30 && d.length % 10 === 0) {    // (the middle half's mean: the odd hiccup and the jitter both out)
          const s = d.slice().sort((a, b) => a - b), mid = s.slice(s.length >> 2, s.length - (s.length >> 2));
          hz = 1000 / (mid.reduce((a, b) => a + b, 0) / mid.length);
        }
      }
      prev = now;
    },
    get hz() { return hz; },
  };
}

/** The frame cap's period (ms) for `fps` on a `hz` display: a whole number of refreshes per frame, so every frame is
 *  on screen for the same time. 30 FPS on 144 Hz is 4.8 refreshes: frames held for 4 then 5 (28 / 35 ms) - the motion
 *  steps unevenly, a juddering walk; this gives 5 (28.8 FPS). 60 on 144 Hz: 2 (72 FPS); 60 on 60 / 30 on 60: 1 / 2.
 *  An unknown refresh (hz 0): the plain period. */
export function capPeriod(fps, hz) {
  if (!(fps > 0)) return 0;
  if (!(hz > 20)) return 1000 / fps;
  const k = Math.max(1, Math.round(hz / fps));
  return 1000 * k / hz;
}
