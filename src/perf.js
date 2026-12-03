// Development-only performance recorder (stage one of the performance work: a baseline we can trust).
// Off unless the page is opened with ?perf or __game.perf.start() is called; off, every hook is one branch.
//
// Per displayed frame it records:
//   interval       ms between this frame and the previous one (requestAnimationFrame timestamps)
//   sim            ms of CPU spent simulating (all of this frame's sub-steps, main.js frame())
//   systems        ms per system, summed over the frame's sub-steps (peds, traffic, ...; main.js laps)
//   submit         ms of CPU spent issuing the render (render(): direct or through the composer). NOT GPU time:
//                  WebGL runs the work later, on the GPU
//   gpu            ms of GPU time for the same render, from EXT_disjoint_timer_query_webgl2 where the browser has it;
//                  read back asynchronously a few frames later, samples from a disjoint period thrown away
//   calls, tris    draw calls and triangles over every pass of the frame (shadow maps, main, post) — renderer.info is
//                  set not to auto-reset while recording and is reset once at the start of render()
// and every half second: geometries / textures / shader programs (counts, not memory), and how many of the city's
// people and vehicles exist vs are visible. Samples go into fixed-size ring buffers; percentiles are computed only
// when report() exports them.
const N = 1 << 14;                         // frames kept (~4.5 min at 60 FPS); older ones are overwritten
export const SYSTEMS = ['player', 'gangs', 'npcLife', 'peds', 'locals', 'combat', 'obstacles', 'delivery', 'npcAI', 'traffic',
  'ambient', 'world', 'daynight', 'police', 'bodies', 'ragdolls', 'camera', 'missions', 'lodCull', 'audio', 'hud', 'minimap'];
export const SYS = Object.freeze(Object.fromEntries(SYSTEMS.map((n, i) => [n, i])));

const now = () => performance.now();
const ring = () => new Float32Array(N);

export function createPerf() {
  const P = {
    on: false, label: '', meta: {},
    n: 0, i: 0,                           // frames recorded, next slot
    interval: ring(), sim: ring(), submit: ring(), calls: ring(), tris: ring(), steps: ring(),
    sys: SYSTEMS.map(() => ring()),
    acc: new Float64Array(SYSTEMS.length), simAcc: 0, stepAcc: 0,
    gpu: ring(), gpuN: 0, gpuI: 0, gpuDisjoint: 0, gpuOn: false,
    snaps: [],                            // { t, geometries, textures, programs, actors }
    events: [],                           // anything worth knowing about the run (a respawn, an arrest, a long stall)
    loadMs: null, t0: 0,
    renderer: null, gl: null, ext: null, queries: [], pool: [], snapT: 0, actors: null, extra: null,
  };

  // ---------------------------------------------------------------- hooks main.js calls
  /** start of a system's timing: returns the time to pass to lap() (0 while off) */
  P.t = () => (P.on ? now() : 0);
  /** a system finished: its time is added to this frame's total for it -> the time to pass to the next lap */
  P.lap = (i, t) => { if (!P.on) return 0; const x = now(); P.acc[i] += x - t; return x; };
  /** a simulation sub-step finished (ms it took) */
  P.step = ms => { if (P.on) { P.simAcc += ms; P.stepAcc++; } };
  /** the frame's presentation (camera, culling, audio, HUD, minimap: once a frame, after the steps) finished, render
   *  excluded: counted with the simulation, as it was when it ran inside every step, so "sim ms" stays comparable */
  P.present = ms => { if (P.on) P.simAcc += ms; };
  /** wrap the render: renderFn() is the game's own render() */
  P.render = renderFn => {
    if (!P.on) { renderFn(); return; }
    const R = P.renderer;
    R.info.reset();
    const q = gpuBegin();
    const t = now();
    renderFn();
    P._submit = now() - t;
    gpuEnd(q);
    P._calls = R.info.render.calls; P._tris = R.info.render.triangles;
  };
  /** the end of a displayed frame (intervalMs: since the previous one) */
  P.frame = intervalMs => {
    if (!P.on) return;
    const k = P.i;
    P.interval[k] = intervalMs; P.sim[k] = P.simAcc; P.steps[k] = P.stepAcc;
    P.submit[k] = P._submit ?? 0; P.calls[k] = P._calls ?? 0; P.tris[k] = P._tris ?? 0;
    for (let s = 0; s < SYSTEMS.length; s++) { P.sys[s][k] = P.acc[s]; P.acc[s] = 0; }
    P.simAcc = 0; P.stepAcc = 0; P._submit = P._calls = P._tris = null;
    P.i = (k + 1) % N; P.n++;
    if (intervalMs > 250) P.event('stall', { ms: Math.round(intervalMs) });
    gpuPoll();
    const t = now();
    if (t - P.snapT > 500) { P.snapT = t; snapshot(); }
  };
  P.event = (kind, data = {}) => { if (P.on && P.events.length < 500) P.events.push({ t: +((now() - P.t0) / 1000).toFixed(2), kind, ...data }); };
  P.loaded = ms => { P.loadMs = ms; };

  // ---------------------------------------------------------------- control
  /** renderer: the game's WebGLRenderer; actors(): { kind: [total, visible] }; extra(): anything else to report */
  P.attach = ({ renderer, actors, extra }) => {
    P.renderer = renderer; P.actors = actors || null; P.extra = extra || null;
    P.gl = renderer.getContext();
    P.ext = P.gl.getExtension?.('EXT_disjoint_timer_query_webgl2') || null;
  };
  P.start = (label = '', meta = {}) => {
    P.reset();
    P.label = label; P.meta = meta; P.on = true; P.t0 = now();
    if (P.renderer) P.renderer.info.autoReset = false;    // count every pass of a frame (reset in render())
    P.gpuOn = !!P.ext;
    return P;
  };
  P.stop = () => {
    P.on = false;
    if (P.renderer) P.renderer.info.autoReset = true;
    for (const q of P.queries) P.gl.deleteQuery(q.q);
    P.queries.length = 0;
    return P;
  };
  P.reset = () => {
    P.n = 0; P.i = 0; P.acc.fill(0); P.simAcc = 0; P.stepAcc = 0;
    P.gpuN = 0; P.gpuI = 0; P.gpuDisjoint = 0; P.snaps.length = 0; P.events.length = 0;
  };

  // ---------------------------------------------------------------- GPU timer queries
  function gpuBegin() {
    if (!P.gpuOn || P.queries.length > 8) return null;     // (8 in flight at most: the GPU is that far behind)
    const gl = P.gl, q = P.pool.pop() || gl.createQuery();
    gl.beginQuery(P.ext.TIME_ELAPSED_EXT, q);
    return q;
  }
  function gpuEnd(q) {
    if (!q) return;
    P.gl.endQuery(P.ext.TIME_ELAPSED_EXT);
    P.queries.push({ q });
  }
  function gpuPoll() {
    if (!P.queries.length) return;
    const gl = P.gl;
    const disjoint = gl.getParameter(P.ext.GPU_DISJOINT_EXT);
    while (P.queries.length) {
      const { q } = P.queries[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      P.queries.shift();
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
      if (disjoint) P.gpuDisjoint++;
      else { P.gpu[P.gpuI] = ns / 1e6; P.gpuI = (P.gpuI + 1) % N; P.gpuN++; }
      P.pool.push(q);
    }
  }

  // ---------------------------------------------------------------- resources and actors (twice a second)
  function snapshot() {
    const R = P.renderer;
    P.snaps.push({ t: +((now() - P.t0) / 1000).toFixed(1), geometries: R?.info.memory.geometries ?? 0, textures: R?.info.memory.textures ?? 0,
      programs: R?.info.programs?.length ?? 0, actors: P.actors ? P.actors() : null });
    if (P.snaps.length > 2000) P.snaps.splice(0, 500);
  }

  /** the last n frames, for the overlay: fps, frame p95, sim / submit / GPU medians, draw calls */
  P.recent = (n = 120) => {
    const m = Math.min(P.n, N, n);
    if (!m) return null;
    const pick = (arr, cnt = m, at = P.i) => { const o = new Float64Array(cnt); for (let j = 0; j < cnt; j++) o[j] = arr[(at - cnt + j + N) % N]; return o; };
    const iv = pick(P.interval), g = Math.min(P.gpuN, N, n);
    return { fps: 1000 / mean(iv), p95: stats(iv).p95, sim: stats(pick(P.sim)).median, submit: stats(pick(P.submit)).median,
      gpu: g ? stats(pick(P.gpu, g, P.gpuI)).median : null, calls: stats(pick(P.calls)).median, tris: stats(pick(P.tris)).median };
  };

  /** the overlay's per-system line: the k costliest systems (by mean ms over the last n frames) with their p50 / p95,
   *  into out[] (its objects reused). No allocation once out holds k rows: called twice a second, never per frame */
  const sysMean = new Float64Array(SYSTEMS.length), sysPick = new Int32Array(8), scratch = new Float64Array(240);
  P.topSystems = (n = 120, k = 4, out = []) => {
    const m = Math.min(P.n, N, n, scratch.length); k = Math.min(k, sysPick.length);
    if (!m) { out.length = 0; return out; }
    for (let s = 0; s < SYSTEMS.length; s++) { const a = P.sys[s]; let t = 0; for (let j = 0; j < m; j++) t += a[(P.i - m + j + N) % N]; sysMean[s] = t / m; }
    let got = 0;
    for (; got < k; got++) {                              // (k small: pick the largest k in turn)
      let best = -1;
      for (let s = 0; s < SYSTEMS.length; s++) { let used = false; for (let q = 0; q < got; q++) if (sysPick[q] === s) used = true; if (!used && sysMean[s] > 0.0005 && (best < 0 || sysMean[s] > sysMean[best])) best = s; }
      if (best < 0) break;
      sysPick[got] = best;
      const a = P.sys[best];
      for (let j = 0; j < m; j++) {                       // (insertion sort into the scratch: no typed-array views made)
        const x = a[(P.i - m + j + N) % N]; let q = j - 1;
        while (q >= 0 && scratch[q] > x) { scratch[q + 1] = scratch[q]; q--; }
        scratch[q + 1] = x;
      }
      const row = out[got] || (out[got] = { name: '', mean: 0, p50: 0, p95: 0 });
      row.name = SYSTEMS[best]; row.mean = sysMean[best];
      row.p50 = scratch[Math.min(m - 1, Math.max(0, Math.ceil(0.5 * m) - 1))]; row.p95 = scratch[Math.min(m - 1, Math.max(0, Math.ceil(0.95 * m) - 1))];
    }
    out.length = got;
    return out;
  };

  // ---------------------------------------------------------------- export
  /** everything recorded so far, summarised (percentiles computed here, not per frame) */
  P.report = () => {
    const m = Math.min(P.n, N);
    const take = arr => { const out = new Float64Array(m); for (let j = 0; j < m; j++) out[j] = arr[(P.i - m + j + N) % N]; return out; };
    const iv = take(P.interval), sim = take(P.sim), sub = take(P.submit);
    const gm = Math.min(P.gpuN, N), gpu = new Float64Array(gm);
    for (let j = 0; j < gm; j++) gpu[j] = P.gpu[(P.gpuI - gm + j + N) % N];
    const systems = {};
    SYSTEMS.forEach((name, s) => { const a = take(P.sys[s]); const st = stats(a); if (st.mean > 0.0005) systems[name] = st; });
    const last = P.snaps[P.snaps.length - 1] || null, first = P.snaps[0] || null;
    return {
      label: P.label, meta: { ...P.meta, ...envMeta(P.renderer) }, recordedS: +((now() - P.t0) / 1000).toFixed(1), frames: m,
      fps: m ? +(1000 / mean(iv)).toFixed(1) : 0,
      interval: { ...stats(iv), over33: count(iv, 33.34), over50: count(iv, 50), over100: count(iv, 100) },
      sim: stats(sim), steps: stats(take(P.steps)), submit: stats(sub),
      gpu: gm ? { ...stats(gpu), samples: gm, disjoint: P.gpuDisjoint } : { supported: !!P.ext, samples: 0, disjoint: P.gpuDisjoint },
      calls: stats(take(P.calls)), triangles: stats(take(P.tris)),
      systems,
      resources: last && { geometries: last.geometries, textures: last.textures, programs: last.programs,
        growth: first && { geometries: last.geometries - first.geometries, textures: last.textures - first.textures, programs: last.programs - first.programs } },
      actors: summariseActors(P.snaps),
      loadMs: P.loadMs, events: P.events.slice(),
      extra: P.extra ? P.extra() : null,
    };
  };
  return P;
}

function mean(a) { let s = 0; for (const x of a) s += x; return a.length ? s / a.length : 0; }
function count(a, over) { let c = 0; for (const x of a) if (x > over) c++; return c; }
function stats(a) {
  if (!a.length) return { n: 0 };
  const s = Float64Array.from(a).sort();
  const q = p => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
  const r = x => +x.toFixed(3);
  return { n: s.length, mean: r(mean(s)), median: r(q(0.5)), p95: r(q(0.95)), p99: r(q(0.99)), max: r(s[s.length - 1]), min: r(s[0]) };
}
function summariseActors(snaps) {
  const out = {};
  for (const sn of snaps) {
    if (!sn.actors) continue;
    for (const [k, [tot, vis]] of Object.entries(sn.actors)) {
      const o = out[k] || (out[k] = { total: [], visible: [] });
      o.total.push(tot); o.visible.push(vis);
    }
  }
  for (const k of Object.keys(out)) out[k] = { total: stats(out[k].total).median, visible: stats(out[k].visible).median, visibleMax: stats(out[k].visible).max };
  return out;
}
function envMeta(R) {
  const nav = globalThis.navigator || {};
  const meta = { userAgent: nav.userAgent ?? null, cores: nav.hardwareConcurrency ?? null, deviceMemoryGB: nav.deviceMemory ?? null,
    window: [globalThis.innerWidth ?? null, globalThis.innerHeight ?? null], devicePixelRatio: globalThis.devicePixelRatio ?? null };
  if (R) {
    const gl = R.getContext(), dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
    meta.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    meta.gpuVendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    meta.pixelRatio = R.getPixelRatio();
    meta.drawingBuffer = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    meta.shadowMap = { enabled: R.shadowMap.enabled, type: R.shadowMap.type };
    meta.timerQuery = !!gl.getExtension?.('EXT_disjoint_timer_query_webgl2');
  }
  return meta;
}

export const Perf = createPerf();
