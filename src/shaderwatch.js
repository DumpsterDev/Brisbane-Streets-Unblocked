// Shader programs for what play adds, built in the background before it is first drawn (phone hitch pass,
// tools/perf/results/phone-baseline-2026-10-08.md). The start-up warm-up (main.js warmShaders) builds the programs of
// everything in the scene then. What comes later - the POLAIR helicopter, a knocked pole's stand-in, the 2026
// characters' cars, people with a bag, Limes and e-bikes, a material whose texture arrived late (a new program
// variant) - built its program on the frame it was first drawn: 130-400 ms on a phone-emulated page, 1.7 s for the
// helicopter (tools/perf/hitch_bench.mjs --phone --progs --trace: three.js setProgram -> onFirstUse -> getUniforms).
// Now, every `every` s on idle time, the scene is walked for program variants not seen before (a material and its
// version, and what about the object changes the program: skinned, instanced, batched, receiving shadows, vertex
// colours, morph targets - one object of each is enough); up to `batch` of them are compiled together with
// renderer.compileAsync against the live scene's lights (KHR_parallel_shader_compile: the driver builds them off the
// main thread), and their new programs are finished (uniforms read) a few at a time on later idle slices. Most of them
// enter the scene out of view (far off, behind you, hidden), so by the time they are drawn their program is ready.
// Programs only: no texture or buffer is uploaded (no memory cost beyond the programs themselves - the iPhone's reason
// for its short start-up warm-up).
import { idleSlice } from './idle.js';

export function createShaderWatch({ renderer, scene, camera, every = 1.5, batch = 24, finishPer = 4, enabled = () => true, alsoCompile = null } = {}) {
  const variants = new Set(), queue = [];
  const list = [], holder = { traverse(f) { for (let i = 0; i < list.length; i++) f(list[i]); }, traverseVisible() {} };
  const pending = [];                // programs compiled, not yet finished
  const stats = { scans: 0, compiled: 0, programs: 0, finished: 0, scanMs: 0, lastScanMs: 0 };
  let timer = null, busy = false, stopped = true, primed = false;
  // (Safari has no requestIdleCallback: src/idle.js takes the gap after a frame that came on time instead of a 30 ms timer)
  const idle = fn => { idleSlice({ timeout: 500 }).then(fn); };
  const keyOf = o => { const m = o.material; return Array.isArray(m) ? m.map(x => x.uuid + ':' + x.version).join() : m.uuid + ':' + m.version; };
  const drawable = o => (o.isMesh || o.isPoints || o.isLine || o.isSprite) && o.material;
  const variantOf = o => {
    const g = o.geometry;
    return keyOf(o) + (o.isSkinnedMesh ? 's' : '') + (o.isInstancedMesh ? 'i' : '') + (o.isBatchedMesh ? 'b' : '') + (o.receiveShadow ? 'r' : '')
      + (g?.attributes?.color ? 'c' : '') + (g?.morphAttributes?.position ? 'm' : '') + (o.instanceColor ? 'k' : '');
  };

  /** remember what the scene holds now without compiling it (the start-up warm-up just did) */
  function prime() {
    scene.traverse(o => { if (drawable(o)) variants.add(variantOf(o)); });
    primed = true;
  }
  /** walk the scene: one object of each variant not seen before joins the queue */
  function scan() {
    const t = performance.now();
    scene.traverse(o => {
      if (!drawable(o)) return;
      const k = variantOf(o);
      if (variants.has(k)) return;
      variants.add(k); queue.push(o);
    });
    stats.scans++; stats.lastScanMs = performance.now() - t; stats.scanMs += stats.lastScanMs;
  }
  async function tick(force = false) {
    timer = null;
    if (stopped && !force) return;
    if (busy || !enabled()) { schedule(); return; }
    busy = true;
    let more = false;
    try {
      // finish what the driver has built since last time (each first read waits for its compile: done by now)
      for (let n = 0; n < finishPer && pending.length; n++) {
        const p = pending.shift();
        try { p.getUniforms(); p.getAttributes(); stats.finished++; } catch { /* lost / disposed */ }
      }
      if (!primed) prime();
      if (!queue.length) scan();
      list.length = 0;
      while (queue.length && list.length < batch) { const o = queue.shift(); if (o.parent) list.push(o); }   // (still in the scene)
      more = queue.length > 0;
      if (list.length) {
        const before = new Set(renderer.info.programs);
        stats.compiled += list.length;
        await renderer.compileAsync(holder, camera, scene).catch(() => {});
        try { await alsoCompile?.(holder); } catch { /* lost */ }   // (and for the lit set-up: src/fxlights.js fxLightsCompileLit - a streamed block has no shader for it otherwise)
        for (const p of renderer.info.programs) if (!before.has(p)) { pending.push(p); stats.programs++; }
        list.length = 0;
      }
    } finally { busy = false; }
    if (more && !stopped) idle(() => tick());   // (more waiting: the next slice soon)
    else schedule();
  }
  function schedule() { if (!stopped && !timer) timer = setTimeout(() => idle(() => tick()), (pending.length ? 0.2 : every) * 1000); }
  return {
    stats, variantOf,
    /** after the start-up warm-up: begin watching (what is in the scene now counts as built) */
    start() { stopped = false; if (!primed) prime(); schedule(); },
    stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; },
    /** one scan + compile slice now (tests): -> the number of objects compiled */
    async now() { const n0 = stats.compiled; if (!primed) prime(); if (timer) { clearTimeout(timer); timer = null; } await tick(true); return stats.compiled - n0; },
    get busy() { return busy; },          // (a compile in flight: src/swat.js's warm-up waits its turn)
    get pending() { return pending.length; },
    get variants() { return variants.size; },
    get queued() { return queue.length; },
  };
}
