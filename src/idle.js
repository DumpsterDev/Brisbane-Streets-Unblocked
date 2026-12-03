// Idle time for background work in play (shader programs built ahead, warm-ups), and finishing shader programs a few
// at a time (the audit of 2026-11-10, F2 and F7).
//
// idleSlice(): Chrome and Firefox have requestIdleCallback. Safari has none, on any iPhone or iPad, and every background
// warm-up here fell back to setTimeout(30-40 ms): its steps then landed wherever the timer fired - in the middle of a
// frame's work, on top of a slow frame - on the one device with no time to spare. Without requestIdleCallback this waits
// for a frame to be presented and takes the gap after it, and only when the frames are coming on time (the last two were
// no more than busyMs apart); a slow stretch is waited out, up to `timeout`.
//
// finishPrograms(): three.js links a program's uniforms and attributes the first time something is DRAWN with it
// (WebGLProgram.getUniforms, a blocking read per uniform). compileAsync alone leaves that for the first draw: 130-400 ms
// a program on a phone-emulated page (src/shaderwatch.js). After a compile has resolved, these reads are all that is
// left of a first use, and they can be done ahead, a few to a slice.
// No three.js, no DOM at import: Node tests load it (tools/test_idle.mjs).

const G = globalThis;

/** -> Promise, resolved on idle time (see above). env: test hooks { ric, raf, setTimeout, now, hidden } */
export function idleSlice({ timeout = 400, busyMs = 45 } = {}, env = null) {
  const ric = env ? env.ric : G.requestIdleCallback, raf = env ? env.raf : G.requestAnimationFrame;
  const later = env?.setTimeout || G.setTimeout, now = env?.now || (() => performance.now()), hidden = env?.hidden || (() => typeof document !== 'undefined' && document.hidden);
  if (typeof ric === 'function') return new Promise(r => ric(() => r('idle'), { timeout }));
  if (typeof raf !== 'function') return new Promise(r => later(() => r('timer'), Math.min(timeout, 40)));
  return new Promise(resolve => {
    const t0 = now(); let prev = 0, done = false;
    const end = why => { if (!done) { done = true; resolve(why); } };
    later(() => end('timeout'), timeout);                      // (a hidden tab draws no frames: never left waiting)
    const frame = t => {
      if (done) return;
      const gap = prev ? t - prev : Infinity; prev = t;
      // after this frame's own work: a task of its own, so the frame is on its way to the screen first
      later(() => { if (done) return; if (gap <= busyMs && !hidden()) end('frame'); else if (now() - t0 < timeout) raf(frame); }, 0);
    };
    raf(frame);
  });
}

/** Wait until play has been smooth for `calmMs` (no frame over busyMs apart), at most maxMs. For a warm-up that used to
 *  start on a fixed timer whatever the player was doing. -> 'calm' | 'timeout' */
export function calmStretch({ calmMs = 1000, busyMs = 50, maxMs = 30000 } = {}, env = null) {
  const raf = env ? env.raf : G.requestAnimationFrame, later = env?.setTimeout || G.setTimeout, now = env?.now || (() => performance.now());
  if (typeof raf !== 'function') return new Promise(r => later(() => r('timeout'), Math.min(maxMs, calmMs)));
  return new Promise(resolve => {
    const t0 = now(); let prev = 0, since = 0, done = false;
    const end = why => { if (!done) { done = true; resolve(why); } };
    later(() => end('timeout'), maxMs);
    const frame = t => {
      if (done) return;
      if (!prev || t - prev > busyMs) since = t;               // (the first frame, or a slow one: the stretch starts again)
      prev = t;
      if (t - since >= calmMs) end('calm'); else if (now() - t0 < maxMs) raf(frame);
    };
    raf(frame);
  });
}

/** every program a set of objects' materials has (three.js keeps them per material: properties.get(m).programs) */
export function programsOf(renderer, objects) {
  const out = new Set();
  const one = m => { const p = m && renderer.properties.get(m); if (!p) return; if (p.currentProgram) out.add(p.currentProgram); if (p.programs) for (const q of p.programs.values()) out.add(q); };
  for (const o of objects) { const m = o?.material; if (Array.isArray(m)) m.forEach(one); else one(m); }
  return [...out];
}

/** Finish programs (read their uniforms and attributes: what a first draw would do), `per` to a slice, pause() between
 *  slices. Call it after the compile that made them has resolved. A program already finished costs nothing (three.js
 *  keeps what it read). -> { programs, ms } */
export async function finishPrograms(programs, { per = 6, pause = () => new Promise(r => setTimeout(r, 0)) } = {}) {
  const list = [...programs]; let ms = 0, n = 0;
  for (let k = 0; k < list.length; k += per) {
    if (k) await pause();
    const t = typeof performance !== 'undefined' ? performance.now() : 0;
    for (const p of list.slice(k, k + per)) { try { p.getUniforms(); p.getAttributes(); n++; } catch { /* lost or disposed */ } }
    ms += (typeof performance !== 'undefined' ? performance.now() : 0) - t;
  }
  return { programs: n, ms: Math.round(ms) };
}
