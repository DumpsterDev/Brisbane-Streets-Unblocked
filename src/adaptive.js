// Adaptive resolution (performance stage three): the pixel ratio steps down a little under sustained load and creeps
// back up when there is room, inside the graphics preset's range (src/graphics.js minDpr .. maxDpr).
//   - one sample per displayed frame; nothing counts while loading, paused, on the big map or with the tab in the
//     background, and a gap (a hidden tab coming back) starts the evidence again: it never drops because of the gap
//   - a moving average of the frame time (one hitch counts as at most twice it); a step of 0.1 only after a whole second over the overload line, and at least
//     two seconds between any two changes
//   - a probe back up after eight seconds near the target (a game held at the display's refresh sits right on its
//     frame time even with room to spare: only trying more tells); a probe the overload follows within 12 s failed,
//     and the next waits twice as long (to 64 s); one that holds puts the wait back to 8 s
//   - if stepping down doesn't make the frames faster, the GPU wasn't what held them up (the CPU is): the resolution
//     goes back to where it was and stays (cpuBound), until the frames are fast again or a minute has passed
//   - stuck at the bottom (or CPU-bound below the top) and still overloaded, it re-checks now and then (20 s, doubling
//     to 160 s): one step back up. If that isn't slower, the lower resolution wasn't buying anything (in a moving scene
//     one lucky reading can pass for "it helped") and the sharper picture stays, climbing on; if it is, back down
export const ADAPT = Object.freeze({
  step: 0.1,            // pixel-ratio change per step
  alpha: 0.08,          // moving-average weight of each frame
  over: 1.2,            // overload: average frame time above target x this (60 FPS: 20 ms) ...
  overFor: 1,           // ... for this long (s)
  near: 1.08,           // room to try more: average within target x this ...
  nearFor: 8,           // ... for this long (s)
  cooldown: 2,          // s between changes
  judgeAfter: 1.5,      // s after a step down to see whether it helped
  helped: 0.06,         // ... it helped if the average dropped by this fraction
  probeFail: 12,        // s: an overload this soon after a probe up means the probe failed
  probeMax: 64,         // s: the longest wait before trying again
  cpuRetry: 60,         // s: CPU-bound, but try a step down again after this long (the scene may have changed)
  recheck: 20,          // s stuck low and overloaded before trying one step back up ...
  recheckMax: 160,      // ... doubling each time that step up turns out slower, to this
  spike: 2,             // one frame counts as at most the average x this (a hitch - a shader compiling - isn't load a
                        // lower resolution would fix; a real slowdown still gets there, 8% a frame), and the first
                        // after a reset as at most the target
  gap: 1000,            // ms: a frame longer than this is a gap (a background tab, a stall), not load
});

export function createAdaptiveResolution({ gfx, targetFps = () => 60, enabled = () => true, onChange = null } = {}) {
  let avg = null, overT = 0, nearT = 0, sinceChange = Infinity, nearFor = ADAPT.nearFor, clock = 0;
  let judging = null, misses = 0, missFrom = null, cpuBound = false, cpuT = 0, probeT = Infinity, stuckT = 0, recheckFor = ADAPT.recheck;
  const log = [], spent = {};                       // spent: seconds of play at each pixel ratio (for measurements)
  function note(kind, d = {}) { log.push({ t: +clock.toFixed(2), kind, dpr: gfx.dpr, avg: avg && +avg.toFixed(2), ...d }); if (log.length > 100) log.shift(); }
  function reset(why = 'reset') {
    avg = null; overT = 0; nearT = 0; judging = null;
    if (why !== 'quiet') note('reset', { why });
  }
  function change(to, why) {
    const from = gfx.dpr, now = gfx.setDpr(to);
    if (now === from) return false;
    sinceChange = 0; overT = 0; nearT = 0; stuckT = 0;
    note(why, { from, to: now });
    onChange?.(now, why);
    return true;
  }
  function judge() {
    if (judging.up) {                                           // a re-check: is the step back up slower?
      const worse = (avg - judging.before) / judging.before, from = judging.from;
      judging = null;
      if (worse >= ADAPT.helped) { recheckFor = Math.min(ADAPT.recheckMax, recheckFor * 2); note('recheck_slower', { worse: +worse.toFixed(3), next: recheckFor }); change(from, 'recheck_back'); }
      else {                                                    // no slower: the lower resolution bought nothing
        cpuBound = true; cpuT = 0; note('cpu_bound', { gain: +(-worse).toFixed(3), via: 'recheck' });
        stuckT = recheckFor - (ADAPT.cooldown + ADAPT.judgeAfter + 0.5);   // (and climb on, a step at a time)
      }
      return;
    }
    const gain = (judging.before - avg) / judging.before, from = judging.from;
    judging = null;
    if (gain >= ADAPT.helped) { misses = 0; missFrom = null; return; }
    if (++misses === 1) missFrom = from;
    if (misses < 2 && gfx.dpr > gfx.minDpr()) return;          // (one more step to be sure, unless there's none left)
    cpuBound = true; cpuT = 0; misses = 0;
    note('cpu_bound', { gain: +gain.toFixed(3) });
    change(missFrom, 'restore');                                // (the lower resolution bought nothing: have it back)
    missFrom = null;
  }
  /** one displayed frame: ms since the last one; active = playing (not loading / paused / on the map / hidden) */
  function sample(ms, active = true) {
    if (!active || !enabled()) { reset('quiet'); return; }
    if (!(ms > 0)) return;
    if (ms > ADAPT.gap) { reset('gap'); return; }
    const dt = ms / 1000;
    clock += dt; sinceChange += dt; probeT += dt; spent[gfx.dpr] = (spent[gfx.dpr] || 0) + dt;
    const target = 1000 / targetFps();
    avg = avg == null ? Math.min(ms, target) : avg + (Math.min(ms, avg * ADAPT.spike) - avg) * ADAPT.alpha;
    if (probeT >= ADAPT.probeFail && probeT - dt < ADAPT.probeFail && nearFor !== ADAPT.nearFor) { nearFor = ADAPT.nearFor; note('probe_held'); }
    if (judging && sinceChange >= ADAPT.judgeAfter) judge();
    if (cpuBound && (cpuT += dt) >= ADAPT.cpuRetry) { cpuBound = false; note('cpu_retry'); }
    if (avg > target * ADAPT.over) {
      nearT = 0; overT += dt;
      if (judging || sinceChange < ADAPT.cooldown || overT < ADAPT.overFor) return;
      if (cpuBound || gfx.dpr <= gfx.minDpr()) {                // can't, or shouldn't, go lower: re-check now and then
        if (gfx.dpr < gfx.maxDpr() && (stuckT += dt) >= recheckFor) {
          const before = avg, from = gfx.dpr;
          if (change(Math.min(gfx.maxDpr(), from + ADAPT.step), 'recheck_up')) judging = { before, from, up: true };
        }
        return;
      }
      if (probeT < ADAPT.probeFail) { nearFor = Math.min(ADAPT.probeMax, nearFor * 2); probeT = Infinity; note('probe_failed', { next: nearFor }); }
      const before = avg, from = gfx.dpr;
      if (change(Math.max(gfx.minDpr(), from - ADAPT.step), 'down')) judging = { before, from };
    } else if (avg <= target * ADAPT.near) {
      overT = 0; nearT += dt;
      if (cpuBound && avg <= target) { cpuBound = false; note('cpu_ok'); }   // (fast again: a step down may help next time)
      if (judging || sinceChange < ADAPT.cooldown || nearT < nearFor || gfx.dpr >= gfx.maxDpr()) return;
      if (change(Math.min(gfx.maxDpr(), gfx.dpr + ADAPT.step), 'probe_up')) probeT = 0;
    } else { overT = Math.max(0, overT - dt); nearT = 0; }
  }
  return {
    sample, reset,
    get average() { return avg; }, get cpuBound() { return cpuBound; }, get log() { return log; }, get nearFor() { return nearFor; },
    get spent() { return { ...spent }; },
  };
}
